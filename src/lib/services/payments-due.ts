/**
 * Payments due: one list of everything the business owes and has paid, read from the records that already exist
 * (supplier invoices, payroll runs and their statutory remittances, staff claims, withholding tax, SST). Nothing
 * here posts or pays; each row links to the screen where the payment is recorded.
 *
 * Due dates are the ones the records carry: the supplier invoice's due date, the payroll run's pay date, the 15th of
 * the month after the payroll month for EPF, SOCSO, EIS, PCB and the HRD levy, LHDN's withholding deadline, and the
 * SST-02 due date of the last taxable period. Zakat and staff claims have no set date.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { addDays, formatDate, localDate } from "@/lib/dates";
import { ACC } from "@/lib/db/seed-data";
import type { ReportDoc } from "@/lib/export";
import { fromSen } from "@/lib/money";
import { payablesAgeing } from "./payables-reports";
import { AGENCIES, PAYROLL_ACCOUNTS, agencyTotals, periodLabel, type Agency } from "./payroll/payroll";
import { sstRegistration } from "./sst-return";
import { withholdingOutstanding } from "./withholding-tax";

export const DUE_TYPES = {
  supplier: "Supplier",
  salaries: "Salaries",
  statutory: "Statutory",
  claim: "Staff claim",
  expense: "Expense (voucher)",
  withholding: "Withholding tax",
  sst: "SST",
} as const;
export type DueType = keyof typeof DUE_TYPES;

export type Timing = "overdue" | "this_week" | "later" | "no_date";
export const TIMING_LABELS: Record<Timing, string> = { overdue: "Overdue", this_week: "Due within 7 days", later: "Due later", no_date: "No set date" };

export type DueRow = {
  key: string;
  type: DueType;
  payee: string;
  reference: string;
  description: string;
  amount: number;
  dueDate: string | null;
  status: "unpaid" | "paid";
  timing: Timing | null; // unpaid rows only
  paidOn: string | null;
  paidReference: string | null;
  href: string;
  action: string;
};

export type LedgerCheck = { account: string; label: string; list: number; ledger: number; difference: number; note?: string };

const r2 = (n: number) => Math.round(n * 100) / 100;
const AGENCY_ORDER: Agency[] = ["epf", "socso", "eis", "pcb", "zakat", "hrd"];
/** EPF, SOCSO, EIS, PCB and the HRD levy are due by the 15th of the month after the wages month; zakat depends on the body. */
const agencyDue = (agency: Agency, year: number, month: number) => {
  if (agency === "zakat") return null;
  const y = month === 12 ? year + 1 : year;
  const m = month === 12 ? 1 : month + 1;
  return `${y}-${String(m).padStart(2, "0")}-15`;
};

function timingOf(due: string | null, today: string): Timing {
  if (!due) return "no_date";
  if (due < today) return "overdue";
  return due <= addDays(today, 7) ? "this_week" : "later";
}

/** Current balance of liability accounts (credit less debit), every posted entry including those dated ahead. */
async function liabilityBalances(codes: string[]): Promise<Map<string, number>> {
  const rows = (
    await db().execute(sql`
      SELECT a.code, COALESCE(SUM(jl.credit - jl.debit), 0) AS balance
      FROM accounts a
      LEFT JOIN journal_lines jl ON jl.account_id = a.id
      LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      WHERE a.code IN (${sql.join(codes.map((c) => sql`${c}`), sql`, `)}) AND (jl.id IS NULL OR je.id IS NOT NULL)
      GROUP BY a.code`)
  ).rows as { code: string; balance: string }[];
  return new Map(rows.map((r) => [r.code, r2(Number(r.balance))]));
}

export type PaymentsDueOptions = {
  today?: string;
  /** Paid rows are those paid on or between these dates. */
  paidFrom: string;
  paidTo: string;
  /** Payroll and claims are shown only to people who may see payroll. */
  payroll: boolean;
};

export async function paymentsDue(opts: PaymentsDueOptions) {
  const today = opts.today ?? localDate();
  const rows: DueRow[] = [];
  const notes: string[] = [];
  const unpaid = (r: Omit<DueRow, "status" | "timing" | "paidOn" | "paidReference">): DueRow => ({ ...r, status: "unpaid", timing: timingOf(r.dueDate, today), paidOn: null, paidReference: null });
  const paid = (r: Omit<DueRow, "status" | "timing" | "dueDate">): DueRow => ({ ...r, status: "paid", timing: null, dueDate: null });

  /* Payment vouchers not yet paid: an invoice on one links to it; an expense or an advance is a row of its own. */
  const openVouchers = (
    await db().execute(sql`
      SELECT v.id, v.voucher_no, v.kind, v.status, v.payee, v.description, v.amount, to_char(v.planned_date, 'YYYY-MM-DD') AS planned,
        COALESCE((SELECT jsonb_agg(a) FROM jsonb_array_elements(v.payload->'allocations') a WHERE (a->>'amount')::numeric > 0), '[]'::jsonb) AS allocations
      FROM payment_vouchers v
      WHERE v.status IN ('draft', 'submitted', 'approved', 'rejected') AND v.kind IN ('supplier', 'expense')
      ORDER BY v.created_at`)
  ).rows as { id: string; voucher_no: string; kind: "supplier" | "expense"; status: string; payee: string; description: string; amount: string; planned: string | null; allocations: { supplierInvoiceId: string; amount: number }[] }[];
  const VSTATUS: Record<string, string> = { draft: "draft", submitted: "waiting for approval", approved: "approved, ready to pay", rejected: "rejected" };
  const voucherFor = new Map<string, (typeof openVouchers)[number]>();
  for (const v of openVouchers) for (const a of v.allocations) if (!voucherFor.has(a.supplierInvoiceId) || v.status === "approved") voucherFor.set(a.supplierInvoiceId, v);
  for (const v of openVouchers) {
    const rest = r2(Number(v.amount) - v.allocations.reduce((a, x) => a + Number(x.amount), 0));
    if (rest <= 0) continue;
    rows.push(
      unpaid({
        key: `pv:${v.id}`,
        type: v.kind === "expense" ? "expense" : "supplier",
        payee: v.payee,
        reference: v.voucher_no,
        description: `${v.kind === "expense" ? v.description : "Advance to supplier"} (voucher ${VSTATUS[v.status]})`,
        amount: rest,
        dueDate: v.planned,
        href: `/accounting/vouchers/${v.id}`,
        action: v.status === "approved" ? "Mark paid" : "Open voucher",
      }),
    );
  }
  if (openVouchers.length) notes.push("Payment vouchers not yet paid are listed against their invoices, or on their own for expenses and advances. Supplier invoices and the ledger change only when a voucher is marked paid.");

  /* Suppliers: open invoices, and payments or credit notes not yet set against an invoice (negative). */
  const ageing = await payablesAgeing(today);
  for (const it of ageing.items) {
    if (it.kind === "invoice") {
      const pv = voucherFor.get(it.id);
      rows.push(
        unpaid({
          key: `inv:${it.id}`,
          type: "supplier",
          payee: it.supplier,
          reference: it.ref,
          description: `${it.supplierRef ? `Invoice ${it.supplierRef}` : "Supplier invoice"}${pv ? ` · ${pv.voucher_no} ${VSTATUS[pv.status]}` : ""}`,
          amount: it.amount,
          dueDate: it.dueDate,
          href: pv ? `/accounting/vouchers/${pv.id}` : `/accounting/vouchers/new?kind=supplier&supplier=${it.supplierId}&invoice=${it.id}`,
          action: pv ? (pv.status === "approved" ? "Mark paid" : "Open voucher") : "Prepare voucher",
        }),
      );
    } else {
      rows.push(
        unpaid({
          key: `${it.kind}:${it.id}`,
          type: "supplier",
          payee: it.supplier,
          reference: it.ref,
          description: it.kind === "payment" ? "Payment not yet set against an invoice" : "Credit note not yet applied",
          amount: it.amount,
          dueDate: null,
          href: it.kind === "payment" ? `/purchasing/payments/${it.id}` : `/purchasing/credit-notes/${it.id}`,
          action: "Set against an invoice",
        }),
      );
    }
  }
  const supplierPaid = (
    await db().execute(sql`
      SELECT p.id, p.payment_no, to_char(p.payment_date, 'YYYY-MM-DD') AS d, p.amount_myr, p.reference, s.name AS supplier
      FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.status = 'posted' AND p.payment_date BETWEEN ${opts.paidFrom} AND ${opts.paidTo}
      ORDER BY p.payment_date DESC, p.payment_no DESC`)
  ).rows as { id: string; payment_no: string; d: string; amount_myr: string; reference: string | null; supplier: string }[];
  const expensePaid = (
    await db().execute(sql`
      SELECT v.id, v.voucher_no, v.payee, v.description, v.amount, to_char(v.paid_date, 'YYYY-MM-DD') AS d, v.bank_reference
      FROM payment_vouchers v
      WHERE v.kind = 'expense' AND v.status = 'paid' AND NOT v.recorded_directly AND v.paid_date BETWEEN ${opts.paidFrom} AND ${opts.paidTo}`)
  ).rows as { id: string; voucher_no: string; payee: string; description: string; amount: string; d: string; bank_reference: string | null }[];
  for (const v of expensePaid) {
    rows.push(paid({ key: `pv:${v.id}`, type: "expense", payee: v.payee, reference: v.voucher_no, description: v.description, amount: r2(Number(v.amount)), paidOn: v.d, paidReference: v.bank_reference, href: `/accounting/vouchers/${v.id}`, action: "View" }));
  }
  for (const p of supplierPaid) {
    rows.push(paid({ key: `pay:${p.id}`, type: "supplier", payee: p.supplier, reference: p.payment_no, description: "Supplier payment", amount: r2(Number(p.amount_myr)), paidOn: p.d, paidReference: p.reference, href: `/purchasing/payments/${p.id}`, action: "View" }));
  }

  /* Withholding tax owed to LHDN, and remittances made. */
  for (const w of await withholdingOutstanding(today)) {
    rows.push(
      unpaid({
        key: `wht:${w.id}`,
        type: "withholding",
        payee: "LHDN",
        reference: w.internalNo,
        description: `${w.code} withheld from ${w.supplier} (${w.form})`,
        amount: r2(Number(w.amountMyr)),
        dueDate: w.dueOn,
        href: "/accounting/withholding",
        action: "Record payment",
      }),
    );
  }
  const whtPaid = (
    await db().execute(sql`
      SELECT id, remittance_no, to_char(payment_date, 'YYYY-MM-DD') AS d, amount_myr, reference
      FROM withholding_remittances WHERE status = 'posted' AND payment_date BETWEEN ${opts.paidFrom} AND ${opts.paidTo}`)
  ).rows as { id: string; remittance_no: string; d: string; amount_myr: string; reference: string | null }[];
  for (const p of whtPaid) {
    rows.push(paid({ key: `whtpay:${p.id}`, type: "withholding", payee: "LHDN", reference: p.remittance_no, description: "Withholding tax remitted", amount: r2(Number(p.amount_myr)), paidOn: p.d, paidReference: p.reference, href: "/accounting/withholding", action: "View" }));
  }

  /* SST: the balance on the SST payable account, due with the return of the last taxable period that has ended. */
  const balances = await liabilityBalances([ACC.payable, ACC.sstPayable, ACC.withholdingPayable, PAYROLL_ACCOUNTS.salariesPayable, ...AGENCY_ORDER.map((a) => AGENCIES[a].account)]);
  const sstBalance = balances.get(ACC.sstPayable) ?? 0;
  const reg = await sstRegistration(today);
  if (sstBalance > 0) {
    const ended = reg.periods.filter((p) => p.end < today).sort((a, b) => (a.end < b.end ? 1 : -1))[0];
    rows.push(
      unpaid({
        key: "sst",
        type: "sst",
        payee: "Royal Malaysian Customs (MySST)",
        reference: ACC.sstPayable,
        description: ended ? `SST payable; return for ${formatDate(ended.start)} – ${formatDate(ended.end)} due ${formatDate(ended.due)}` : "SST payable (balance on the account)",
        amount: sstBalance,
        dueDate: ended?.due ?? null,
        href: "/accounting/tax",
        action: "Prepare SST-02",
      }),
    );
    notes.push(
      `The SST row is the balance on ${ACC.sstPayable} SST Payable, which includes tax collected in the period still running. The SST-02 return gives the amount due for each period. SST payments are not recorded as a separate document: post the payment against ${ACC.sstPayable} (an expense or journal) and the balance falls.`,
    );
  }

  /* Payroll: approved runs not yet paid, statutory amounts not yet remitted, and what was paid in the period. */
  if (opts.payroll) {
    const runs = (
      await db().execute(sql`
        SELECT r.id, r.run_no, r.period_year, r.period_month, to_char(r.pay_date, 'YYYY-MM-DD') AS pay_date, r.status, r.total_net, r.remittances, r.employee_count,
               (SELECT to_char(je.entry_date, 'YYYY-MM-DD') FROM journal_entries je WHERE je.source_type = 'payroll_run' AND je.source_id = r.id::text AND je.source_event = 'payment' AND je.reversal_of_id IS NULL LIMIT 1) AS paid_on
        FROM payroll_runs r WHERE r.status IN ('approved', 'paid')
        ORDER BY r.period_year, r.period_month`)
    ).rows as { id: string; run_no: string; period_year: number; period_month: number; pay_date: string; status: string; total_net: string; remittances: Record<string, { date: string; reference?: string | null; amount: string }>; employee_count: number; paid_on: string | null }[];
    for (const run of runs) {
      const period = periodLabel(run.period_year, run.period_month);
      const href = `/hr/payroll/${run.id}`;
      if (run.status === "approved") {
        rows.push(unpaid({ key: `sal:${run.id}`, type: "salaries", payee: `${run.employee_count} employee(s)`, reference: run.run_no, description: `Net salaries — ${period}`, amount: r2(Number(run.total_net)), dueDate: run.pay_date, href, action: "Record payment" }));
      } else if (run.paid_on && run.paid_on >= opts.paidFrom && run.paid_on <= opts.paidTo) {
        rows.push(paid({ key: `sal:${run.id}`, type: "salaries", payee: `${run.employee_count} employee(s)`, reference: run.run_no, description: `Net salaries — ${period}`, amount: r2(Number(run.total_net)), paidOn: run.paid_on, paidReference: null, href, action: "View" }));
      }
      const owed = await agencyTotals(db(), run.id);
      for (const agency of AGENCY_ORDER) {
        const remitted = run.remittances[agency];
        if (remitted) {
          if (remitted.date >= opts.paidFrom && remitted.date <= opts.paidTo) {
            rows.push(paid({ key: `remit:${run.id}:${agency}`, type: "statutory", payee: AGENCIES[agency].label, reference: run.run_no, description: `${period} contributions`, amount: r2(Number(remitted.amount)), paidOn: remitted.date, paidReference: remitted.reference ?? null, href, action: "View" }));
          }
        } else if (owed[agency] > 0) {
          rows.push(unpaid({ key: `remit:${run.id}:${agency}`, type: "statutory", payee: AGENCIES[agency].label, reference: run.run_no, description: `${period} contributions`, amount: Number(fromSen(owed[agency])), dueDate: agencyDue(agency, run.period_year, run.period_month), href, action: "Record payment" }));
        }
      }
    }

    const drafts = (await db().execute(sql`SELECT run_no FROM payroll_runs WHERE status = 'draft' ORDER BY period_year, period_month`)).rows as { run_no: string }[];
    if (drafts.length) notes.push(`Draft payroll run(s) ${drafts.map((d) => d.run_no).join(", ")} are not listed: salaries and contributions are owed once a run is approved.`);

    /* Claims approved and not in an approved run: paid directly, or in the next payroll run once that run is approved. */
    const claims = (
      await db().execute(sql`
        SELECT c.id, c.claim_no, c.description, c.amount, e.full_name, r.run_no
        FROM expense_claims c JOIN employees e ON e.id = c.employee_id
        LEFT JOIN payroll_runs r ON r.id = c.payroll_run_id
        WHERE c.status = 'approved' AND (c.payroll_run_id IS NULL OR r.status = 'draft')
        ORDER BY c.claim_no`)
    ).rows as { id: string; claim_no: string; description: string; amount: string; full_name: string; run_no: string | null }[];
    for (const c of claims) {
      rows.push(
        unpaid({
          key: `claim:${c.id}`,
          type: "claim",
          payee: c.full_name,
          reference: c.claim_no,
          description: c.run_no ? `${c.description} (in draft payroll run ${c.run_no})` : c.description,
          amount: r2(Number(c.amount)),
          dueDate: null,
          href: "/hr/claims?status=approved",
          action: c.run_no ? "Paid with payroll" : "Pay directly",
        }),
      );
    }
    if (claims.length) notes.push("Approved staff claims are not yet in the accounts: the cost is posted when the claim is paid, directly or through payroll.");
    const claimsPaid = (
      await db().execute(sql`
        SELECT c.id, c.claim_no, c.description, c.amount, e.full_name, to_char(je.entry_date, 'YYYY-MM-DD') AS d
        FROM journal_entries je JOIN expense_claims c ON c.id::text = je.source_id JOIN employees e ON e.id = c.employee_id
        WHERE je.source_type = 'expense_claim' AND je.source_event LIKE 'payment%' AND je.reversal_of_id IS NULL
          AND NOT EXISTS (SELECT 1 FROM journal_entries rv WHERE rv.reversal_of_id = je.id)
          AND je.entry_date BETWEEN ${opts.paidFrom} AND ${opts.paidTo}`)
    ).rows as { id: string; claim_no: string; description: string; amount: string; full_name: string; d: string }[];
    for (const c of claimsPaid) {
      rows.push(paid({ key: `claimpay:${c.id}`, type: "claim", payee: c.full_name, reference: c.claim_no, description: `${c.description} (paid directly)`, amount: r2(Number(c.amount)), paidOn: c.d, paidReference: null, href: "/hr/claims?status=paid", action: "View" }));
    }
  }

  rows.sort((a, b) => {
    if (a.status !== b.status) return a.status === "unpaid" ? -1 : 1;
    if (a.status === "paid") return (b.paidOn ?? "").localeCompare(a.paidOn ?? "") || a.reference.localeCompare(b.reference);
    if (a.dueDate !== b.dueDate) return a.dueDate === null ? 1 : b.dueDate === null ? -1 : a.dueDate.localeCompare(b.dueDate);
    return a.payee.localeCompare(b.payee) || a.reference.localeCompare(b.reference);
  });

  /* The list against the ledger: each payable account should equal what the list says is still owed. */
  const sumUnpaid = (pred: (r: DueRow) => boolean) => r2(rows.filter((r) => r.status === "unpaid" && pred(r)).reduce((a, r) => a + r.amount, 0));
  const check = (account: string, label: string, list: number, ledger: number, note?: string): LedgerCheck => ({ account, label, list, ledger, difference: r2(list - ledger), note });
  const checks: LedgerCheck[] = [
    check(ACC.payable, "Trade payables (suppliers)", ageing.totals.total, ageing.totals.ledger, ageing.totals.difference ? "See Payables for the difference by supplier." : undefined),
    check(ACC.withholdingPayable, "Withholding tax payable", sumUnpaid((r) => r.type === "withholding"), balances.get(ACC.withholdingPayable) ?? 0),
  ];
  if (opts.payroll) {
    checks.push(check(PAYROLL_ACCOUNTS.salariesPayable, "Salaries payable", sumUnpaid((r) => r.type === "salaries"), balances.get(PAYROLL_ACCOUNTS.salariesPayable) ?? 0));
    for (const agency of AGENCY_ORDER) {
      const account = AGENCIES[agency].account;
      const list = sumUnpaid((r) => r.type === "statutory" && r.payee === AGENCIES[agency].label);
      const ledger = balances.get(account) ?? 0;
      if (list || ledger) checks.push(check(account, `${AGENCIES[agency].label} payable`, list, ledger));
    }
  }

  const open = rows.filter((r) => r.status === "unpaid");
  const totals = {
    unpaid: r2(open.reduce((a, r) => a + r.amount, 0)),
    overdue: r2(open.filter((r) => r.timing === "overdue").reduce((a, r) => a + r.amount, 0)),
    thisWeek: r2(open.filter((r) => r.timing === "this_week").reduce((a, r) => a + r.amount, 0)),
    paid: r2(rows.filter((r) => r.status === "paid").reduce((a, r) => a + r.amount, 0)),
    overdueCount: open.filter((r) => r.timing === "overdue").length,
  };
  return { today, paidFrom: opts.paidFrom, paidTo: opts.paidTo, rows, checks, totals, notes };
}

export type PaymentsDue = Awaited<ReturnType<typeof paymentsDue>>;

export function filterRows(rows: DueRow[], f: { status?: string; type?: string; timing?: string }) {
  return rows.filter(
    (r) =>
      (!f.status || f.status === "all" || r.status === f.status) &&
      (!f.type || r.type === f.type) &&
      (!f.timing || r.timing === f.timing),
  );
}

export function paymentsDueDoc(d: PaymentsDue, rows: DueRow[]): ReportDoc {
  return {
    title: "Payments due",
    subtitle: `At ${formatDate(d.today)}`,
    meta: [
      { label: "As at", value: formatDate(d.today) },
      { label: "Paid rows", value: `${formatDate(d.paidFrom)} – ${formatDate(d.paidTo)}` },
    ],
    kpis: [
      { label: "Still to pay", value: d.totals.unpaid, format: "money" },
      { label: "Overdue", value: d.totals.overdue, format: "money" },
      { label: "Due within 7 days", value: d.totals.thisWeek, format: "money" },
      { label: "Paid in the period", value: d.totals.paid, format: "money" },
    ],
    sheets: [
      {
        name: "Payments",
        columns: [
          { key: "status", label: "Status" },
          { key: "when", label: "Due / timing" },
          { key: "dueDate", label: "Due date", format: "date" },
          { key: "paidOn", label: "Paid on", format: "date" },
          { key: "type", label: "Type" },
          { key: "payee", label: "Pay to" },
          { key: "reference", label: "Reference" },
          { key: "description", label: "Description" },
          { key: "paidReference", label: "Payment reference" },
          { key: "amount", label: "Amount (MYR)", format: "money" },
          { key: "done", label: "Done ✓" },
        ],
        rows: rows.map((r) => ({
          status: r.status === "paid" ? "Paid" : "Unpaid",
          when: r.timing ? TIMING_LABELS[r.timing] : "",
          dueDate: r.dueDate,
          paidOn: r.paidOn,
          type: DUE_TYPES[r.type],
          payee: r.payee,
          reference: r.reference,
          description: r.description,
          paidReference: r.paidReference,
          amount: r.amount,
          done: r.status === "paid" ? "✓" : "",
        })),
      },
      {
        name: "Ledger check",
        columns: [
          { key: "account", label: "Account" },
          { key: "label", label: "Payable" },
          { key: "list", label: "Still to pay (list)", format: "money" },
          { key: "ledger", label: "Ledger balance", format: "money" },
          { key: "difference", label: "Difference", format: "money" },
        ],
        rows: d.checks.map((c) => ({ ...c })),
      },
    ],
    notes: [
      "Read from the ERP's records; nothing on this list pays or posts. Record each payment on its own screen once it has been made through the bank or the agency's portal.",
      "Due dates: supplier invoice due date; payroll pay date; the 15th of the following month for EPF, SOCSO, EIS, PCB and the HRD levy; LHDN's withholding deadline; the SST-02 due date. Zakat and staff claims have no set date here.",
      ...d.notes,
    ],
  };
}
