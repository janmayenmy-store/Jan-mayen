/**
 * Accounting operations on the management ledger: expenses, manual journals, bank statement import and
 * reconciliation, opening inventory, receivables, SST summary and LHDN e-Invoice preparation.
 *
 * Management vs official records: this ledger is built from operational data for decision-making.
 * Statutory accounts, tax returns (SST-02, Form PA/B) and e-Invoice submission remain the responsibility
 * of the company and its accountant; exports here are inputs to that process.
 */
import { createHash } from "node:crypto";
import Papa from "papaparse";
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/lib/db";
import { ACC, CONTROL_ACCOUNTS } from "@/lib/db/seed-data";
import { DomainError } from "@/lib/errors";
import { addDays, localDate, periodBounds, type Period } from "@/lib/dates";
import { fromSen, toSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";
import { audit } from "@/lib/audit";
import { FIXED_ASSET_ACCOUNT_MESSAGE, fixedAssetCodes, postEntry, reverseEntry } from "./ledger";
import { createSupplierInvoiceTx, postSupplierInvoiceTx, PurchasingError, voidSupplierInvoiceTx } from "./purchasing";

export class AccountingError extends DomainError {}

/* ───────────────────────────── Expenses ───────────────────────────── */

export type ExpenseInput = {
  expenseDate: string;
  categoryId: string;
  payee?: string | null;
  description: string;
  amount: number; // excluding tax
  taxAmount?: number;
  paymentMethod: "bank" | "cash" | "card" | "unpaid";
  bankAccountId?: string | null;
  supplierId?: string | null;
  campaignId?: string | null;
  orderId?: string | null;
  reference?: string | null;
};

export async function createExpense(userId: string, input: ExpenseInput) {
  return db().transaction((tx) => createExpenseTx(tx, userId, input));
}

export async function createExpenseTx(tx: Tx, userId: string, input: ExpenseInput) {
  const amountSen = toSen(input.amount);
  const taxSen = toSen(input.taxAmount ?? 0);
  if (amountSen <= 0) throw new AccountingError("Enter the expense amount");
  if (taxSen < 0) throw new AccountingError("Tax cannot be negative");
  if ((input.paymentMethod === "bank" || input.paymentMethod === "card") && !input.bankAccountId) throw new AccountingError("Choose the bank or card account it was paid from");
  const owedToSupplier = input.paymentMethod === "unpaid" && !!input.supplierId;
  if (owedToSupplier && !input.reference?.trim()) throw new AccountingError("Enter the supplier's invoice number as the reference: an unpaid bill from a supplier is recorded as a supplier invoice");
  {
    const [cat] = await tx
      .select({ id: schema.expenseCategories.id, name: schema.expenseCategories.name, code: schema.accounts.code })
      .from(schema.expenseCategories)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId))
      .where(eq(schema.expenseCategories.id, input.categoryId))
      .limit(1);
    if (!cat) throw new AccountingError("Expense category not found");
    if ((await fixedAssetCodes(tx, [cat.code])).length) throw new AccountingError(FIXED_ASSET_ACCOUNT_MESSAGE(cat.code));
    if (CONTROL_ACCOUNTS.includes(cat.code) && !(cat.code === ACC.grni && owedToSupplier)) {
      throw new AccountingError(
        cat.code === ACC.grni
          ? "Goods received are settled through the supplier's invoice: choose the supplier and \"Not yet paid\" to record it, then pay it under Purchasing → Payments"
          : `${cat.name} posts to control account ${cat.code}, which only its own documents may change`,
      );
    }
    let creditAccount: string | null;
    if (input.paymentMethod === "cash") creditAccount = ACC.cash;
    else if (owedToSupplier) creditAccount = null; // the supplier invoice credits 2000
    else if (input.paymentMethod === "unpaid") creditAccount = "2300";
    else {
      const [bank] = await tx
        .select({ code: schema.accounts.code })
        .from(schema.bankAccounts)
        .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
        .where(eq(schema.bankAccounts.id, input.bankAccountId!))
        .limit(1);
      if (!bank) throw new AccountingError("Bank account not found");
      creditAccount = bank.code;
    }
    const expenseNo = await nextNumber(tx, "EXP");
    const totalSen = amountSen + taxSen;
    let supplierInvoiceId: string | null = null;
    if (owedToSupplier) {
      try {
        const inv = await createSupplierInvoiceTx(tx, userId, {
          supplierId: input.supplierId!,
          supplierInvoiceNo: input.reference!.trim(),
          invoiceDate: input.expenseDate,
          currency: "MYR",
          exchangeRate: 1,
          note: `Recorded from expense ${expenseNo}`,
          lines: [{ description: `${cat.name}: ${input.description}`, accountCode: cat.code, quantity: 1, unitPrice: amountSen / 100, taxAmount: taxSen / 100 }],
        });
        await postSupplierInvoiceTx(tx, inv.id, userId);
        supplierInvoiceId = inv.id;
      } catch (e) {
        if (e instanceof PurchasingError) throw new AccountingError(e.message);
        throw e;
      }
    }
    const [exp] = await tx
      .insert(schema.expenses)
      .values({
        expenseNo,
        expenseDate: input.expenseDate,
        categoryId: input.categoryId,
        payee: input.payee,
        description: input.description,
        amount: fromSen(amountSen),
        taxAmount: fromSen(taxSen),
        total: fromSen(totalSen),
        paymentMethod: input.paymentMethod,
        bankAccountId: input.bankAccountId || null,
        supplierId: input.supplierId || null,
        campaignId: input.campaignId || null,
        orderId: input.orderId || null,
        reference: input.reference,
        supplierInvoiceId,
        createdBy: userId,
      })
      .returning();
    // Purchase tax (SST) paid is not recoverable, so it is part of the expense.
    if (creditAccount) {
      await postEntry(tx, {
        date: input.expenseDate,
        description: `${expenseNo} ${cat.name}: ${input.description}`,
        sourceType: "expense",
        sourceId: exp.id,
        lines: [
          { account: cat.code, debit: totalSen, supplierId: input.supplierId || null },
          { account: creditAccount, credit: totalSen, supplierId: input.supplierId || null },
        ],
        userId,
      });
    }
    await audit({ userId, action: "accounting.expense.create", entityType: "expense", entityId: exp.id, summary: `${expenseNo} RM ${fromSen(totalSen)} ${cat.name}` }, tx);
    return exp;
  }
}

export async function voidExpense(id: string, userId: string, reason: string) {
  return db().transaction((tx) => voidExpenseTx(tx, id, userId, reason));
}

export async function voidExpenseTx(tx: Tx, id: string, userId: string, reason: string) {
  {
    const [exp] = await tx.select().from(schema.expenses).where(eq(schema.expenses.id, id)).for("update").limit(1);
    if (!exp) throw new AccountingError("Expense not found");
    if (exp.status === "void") throw new AccountingError("Already void");
    const [je] = await tx
      .select({ id: schema.journalEntries.id })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "expense"), eq(schema.journalEntries.sourceId, exp.id), eq(schema.journalEntries.sourceEvent, "main")))
      .limit(1);
    if (exp.supplierInvoiceId) {
      const [inv] = await tx.select({ status: schema.supplierInvoices.status, paid: schema.supplierInvoices.amountPaidMyr, no: schema.supplierInvoices.internalNo }).from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, exp.supplierInvoiceId)).limit(1);
      if (inv && toSen(inv.paid) > 0) throw new AccountingError(`Supplier invoice ${inv.no} for this expense has payments allocated; it cannot be voided`);
      if (inv && inv.status !== "void") await voidSupplierInvoiceTx(tx, exp.supplierInvoiceId, userId, reason || `Expense ${exp.expenseNo} voided`);
    }
    // Expenses recorded before supplier bills became supplier invoices carry their own entry.
    if (je) await reverseEntry(tx, je.id, localDate(), userId, reason || "Expense voided");
    await tx.update(schema.expenses).set({ status: "void" }).where(eq(schema.expenses.id, id));
    await audit({ userId, action: "accounting.expense.void", entityType: "expense", entityId: id, summary: `${exp.expenseNo}: ${reason}` }, tx);
    return exp;
  }
}

/**
 * Before Phase 0, an unpaid expense owed to a supplier credited 2000 directly, so it never appeared in the
 * payables subledger and could not be allocated a payment. This gives each such expense a posted supplier
 * invoice record. No new ledger entry is made: the expense's own entry already credited 2000. Afterwards
 * the invoice can be paid, or matched to an unallocated payment, under Purchasing.
 */
export async function convertLegacySupplierExpenses(userId: string) {
  return db().transaction(async (tx) => {
    const legacy = (
      await tx.execute(sql`
        SELECT x.id, x.expense_no, x.expense_date, x.supplier_id, x.reference, x.description, x.amount, x.tax_amount, x.total,
               c.account_id, c.name AS category, s.payment_terms_days
        FROM expenses x
        JOIN expense_categories c ON c.id = x.category_id
        JOIN suppliers s ON s.id = x.supplier_id
        WHERE x.status = 'posted' AND x.payment_method = 'unpaid' AND x.supplier_id IS NOT NULL AND x.supplier_invoice_id IS NULL
          AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'expense' AND je.source_id = x.id::text AND je.source_event = 'main')
        ORDER BY x.expense_date, x.expense_no
        FOR UPDATE OF x`)
    ).rows as { id: string; expense_no: string; expense_date: string; supplier_id: string; reference: string | null; description: string; amount: string; tax_amount: string; total: string; account_id: string; category: string; payment_terms_days: number }[];
    const converted: string[] = [];
    for (const x of legacy) {
      let invoiceNo = x.reference?.trim() || x.expense_no;
      const [dup] = await tx
        .select({ id: schema.supplierInvoices.id })
        .from(schema.supplierInvoices)
        .where(and(eq(schema.supplierInvoices.supplierId, x.supplier_id), eq(schema.supplierInvoices.supplierInvoiceNo, invoiceNo)))
        .limit(1);
      if (dup) invoiceNo = `${invoiceNo} (${x.expense_no})`;
      const internalNo = await nextNumber(tx, "SI");
      const [inv] = await tx
        .insert(schema.supplierInvoices)
        .values({
          internalNo,
          supplierInvoiceNo: invoiceNo,
          supplierId: x.supplier_id,
          invoiceDate: x.expense_date,
          dueDate: addDays(x.expense_date, x.payment_terms_days),
          currency: "MYR",
          exchangeRate: "1",
          subtotal: x.amount,
          taxAmount: x.tax_amount,
          total: x.total,
          totalMyr: x.total,
          status: "posted",
          note: `Converted from expense ${x.expense_no}; its ledger entry is the expense's`,
          createdBy: userId,
        })
        .returning({ id: schema.supplierInvoices.id });
      await tx.insert(schema.supplierInvoiceLines).values({ supplierInvoiceId: inv.id, accountId: x.account_id, description: `${x.category}: ${x.description}`, quantity: "1", unitPrice: Number(x.amount).toFixed(4), amount: x.amount });
      await tx.update(schema.expenses).set({ supplierInvoiceId: inv.id }).where(eq(schema.expenses.id, x.id));
      converted.push(`${x.expense_no} → ${internalNo}`);
    }
    if (converted.length) await audit({ userId, action: "accounting.expense.convert_to_supplier_invoice", entityType: "expense", summary: converted.join(", ") }, tx);
    return { converted: converted.length };
  });
}

/* ───────────────────────────── Manual journals ───────────────────────────── */

export type ManualJournalLine = {
  accountCode: string;
  debit?: number;
  credit?: number;
  description?: string;
  supplierId?: string | null;
  customerId?: string | null;
};

const JOURNAL_BLOCKED: Record<string, string> = {
  [ACC.inventory]: "Inventory (1200) changes only through stock documents: goods receipts, stock adjustments, stock counts and the Shopify stock sync, so the valuation and the ledger stay equal",
  [ACC.grni]: "Goods received not invoiced (2100) is cleared by recording the supplier's invoice against the goods receipt",
};

/**
 * Manual journal on the management ledger. Lines on payables (2000) or receivables (1100) must name the
 * supplier or customer and carry a written reason, so the subledgers can include them; inventory and GRNI
 * cannot be journalled. The database enforces the same rules.
 */
export type ManualJournalInput = { date: string; description: string; lines: ManualJournalLine[]; controlReason?: string | null };

export async function createManualJournal(userId: string, input: ManualJournalInput) {
  return db().transaction((tx) => createManualJournalTx(tx, userId, input));
}

export async function createManualJournalTx(tx: Tx, userId: string, input: ManualJournalInput) {
  const lines = input.lines.map((l) => ({
    account: l.accountCode,
    debit: toSen(l.debit ?? 0),
    credit: toSen(l.credit ?? 0),
    description: l.description,
    supplierId: l.supplierId || null,
    customerId: l.customerId || null,
  }));
  if (lines.some((l) => l.debit < 0 || l.credit < 0 || (l.debit > 0 && l.credit > 0))) throw new AccountingError("Each line has either a debit or a credit, not both");
  const dr = lines.reduce((a, l) => a + l.debit, 0);
  const cr = lines.reduce((a, l) => a + l.credit, 0);
  if (dr === 0 || dr !== cr) throw new AccountingError(`Debits (RM ${fromSen(dr)}) must equal credits (RM ${fromSen(cr)})`);
  for (const l of lines) {
    if (JOURNAL_BLOCKED[l.account]) throw new AccountingError(JOURNAL_BLOCKED[l.account]);
    if (l.account === ACC.payable && !l.supplierId) throw new AccountingError("Name the supplier on each accounts payable (2000) line, so the supplier's balance includes it");
    if (l.account === ACC.receivable && !l.customerId) throw new AccountingError("Name the customer on each accounts receivable (1100) line, so the customer's balance includes it");
  }
  const touchesControl = lines.some((l) => CONTROL_ACCOUNTS.includes(l.account));
  const reason = input.controlReason?.trim() ?? "";
  if (touchesControl && reason.length < 10) throw new AccountingError("Explain why payables or receivables are being adjusted by journal (at least 10 characters); the reason is kept with the entry and in the audit log");
  {
    const assetCodes = await fixedAssetCodes(tx, lines.map((l) => l.account));
    if (assetCodes.length) throw new AccountingError(FIXED_ASSET_ACCOUNT_MESSAGE(assetCodes[0]));
    const supplierIds = [...new Set(lines.map((l) => l.supplierId).filter((x): x is string => !!x))];
    const customerIds = [...new Set(lines.map((l) => l.customerId).filter((x): x is string => !!x))];
    if (supplierIds.length) {
      const found = await tx.select({ id: schema.suppliers.id }).from(schema.suppliers).where(inArray(schema.suppliers.id, supplierIds));
      if (found.length !== supplierIds.length) throw new AccountingError("A supplier on this journal was not found");
    }
    if (customerIds.length) {
      const found = await tx.select({ id: schema.customers.id }).from(schema.customers).where(inArray(schema.customers.id, customerIds));
      if (found.length !== customerIds.length) throw new AccountingError("A customer on this journal was not found");
    }
    const ref = await nextNumber(tx, "MJ");
    const description = touchesControl ? `${ref}: ${input.description} — control account adjustment: ${reason}` : `${ref}: ${input.description}`;
    const res = await postEntry(tx, { date: input.date, description, sourceType: "manual", sourceId: ref, lines, userId });
    await audit({ userId, action: touchesControl ? "accounting.journal.control_adjustment" : "accounting.journal.create", entityType: "journal_entry", entityId: res?.id, summary: touchesControl ? `${ref} RM ${fromSen(dr)}; reason: ${reason}` : `${ref} RM ${fromSen(dr)}` }, tx);
    return res;
  }
}

export async function reverseJournal(entryId: string, userId: string, reason: string, date = localDate()) {
  return db().transaction((tx) => reverseJournalTx(tx, entryId, userId, reason, date));
}

export async function reverseJournalTx(tx: Tx, entryId: string, userId: string, reason: string, date = localDate()) {
  const [je] = await tx.select().from(schema.journalEntries).where(eq(schema.journalEntries.id, entryId)).limit(1);
  if (!je) throw new AccountingError("Journal entry not found");
  if (je.sourceType !== "manual") throw new AccountingError("Only manual journals can be reversed here. Void or correct the source document instead.");
  const res = await reverseEntry(tx, entryId, date, userId, reason);
  await audit({ userId, action: "accounting.journal.reverse", entityType: "journal_entry", entityId: entryId, summary: reason }, tx);
  return res;
}

/* ───────────────────────────── Opening inventory ───────────────────────────── */

/**
 * Posts the value of stock imported as opening quantities (from Shopify or opening adjustments) to the ledger:
 * Dr 1200 Inventory / Cr 3900 Opening balance equity. Units without a cost are listed, never valued at a guess.
 */
export async function openingInventoryPreview() {
  const [r] = (
    await db().execute(sql`
      SELECT COALESCE(SUM(quantity_received * unit_cost) FILTER (WHERE unit_cost > 0), 0) AS value,
             COALESCE(SUM(quantity_received) FILTER (WHERE unit_cost > 0), 0)::int AS units,
             COALESCE(SUM(quantity_received) FILTER (WHERE unit_cost = 0), 0)::int AS units_without_cost
      FROM cost_layers WHERE source_type = 'opening'
    `)
  ).rows as { value: string; units: number; units_without_cost: number }[];
  const [posted] = await db()
    .select({ id: schema.journalEntries.id, entryNo: schema.journalEntries.entryNo, date: schema.journalEntries.entryDate })
    .from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.sourceType, "opening_inventory"), eq(schema.journalEntries.sourceId, "initial")))
    .limit(1);
  return { value: Math.round(Number(r.value) * 100) / 100, units: r.units, unitsWithoutCost: r.units_without_cost, posted: posted ?? null };
}

export async function postOpeningInventory(userId: string, date: string) {
  const p = await openingInventoryPreview();
  if (p.posted) throw new AccountingError(`Opening inventory is already posted (${p.posted.entryNo})`);
  if (p.value <= 0) throw new AccountingError("There is no costed opening stock to post. Add unit costs in Shopify or on the variants first.");
  return db().transaction(async (tx) => {
    const res = await postEntry(tx, {
      date,
      description: `Opening inventory: ${p.units} units at cost${p.unitsWithoutCost ? ` (${p.unitsWithoutCost} units without cost not valued)` : ""}`,
      sourceType: "opening_inventory",
      sourceId: "initial",
      lines: [
        { account: ACC.inventory, debit: toSen(p.value) },
        { account: ACC.openingEquity, credit: toSen(p.value) },
      ],
      userId,
    });
    await audit({ userId, action: "accounting.opening_inventory.post", entityType: "journal_entry", entityId: res?.id, summary: `RM ${p.value.toFixed(2)}` }, tx);
    return res;
  });
}

/* ───────────────────────────── Bank statements & reconciliation ───────────────────────────── */

export type BankCsvMapping = {
  date: string;
  description: string;
  reference?: string;
  /** Either one signed amount column, or separate money-in / money-out columns. */
  amount?: string;
  moneyIn?: string;
  moneyOut?: string;
  balance?: string;
  dateFormat: "YYYY-MM-DD" | "DD/MM/YYYY" | "MM/DD/YYYY" | "DD-MM-YYYY" | "DD MMM YYYY";
};

const MONTHS: Record<string, string> = { jan: "01", feb: "02", mar: "03", apr: "04", may: "05", jun: "06", jul: "07", aug: "08", sep: "09", oct: "10", nov: "11", dec: "12" };

export function parseDate(v: string, fmt: BankCsvMapping["dateFormat"]): string | null {
  const s = v.trim();
  let y: string, m: string, d: string;
  if (fmt === "YYYY-MM-DD") [y, m, d] = s.split(/[-/]/);
  else if (fmt === "DD/MM/YYYY") [d, m, y] = s.split("/");
  else if (fmt === "MM/DD/YYYY") [m, d, y] = s.split("/");
  else if (fmt === "DD-MM-YYYY") [d, m, y] = s.split("-");
  else {
    const parts = s.split(/[\s-]+/);
    [d, m, y] = [parts[0], MONTHS[parts[1]?.slice(0, 3).toLowerCase()] ?? "", parts[2]];
  }
  if (!y || !m || !d) return null;
  if (y.length === 2) y = `20${y}`;
  const iso = `${y.padStart(4, "0")}-${m.padStart(2, "0")}-${d.padStart(2, "0")}`;
  const t = Date.parse(`${iso}T00:00:00Z`);
  return Number.isFinite(t) && new Date(t).toISOString().slice(0, 10) === iso ? iso : null;
}

/**
 * Reads a date whose format is detected from the value itself (for analytics exports where the format is not
 * chosen by the user). Slash and dash dates are read day-first, the Malaysian convention.
 */
export function parseDateAuto(v: string): string | null {
  const s = v.trim();
  if (!s) return null;
  if (/^\d{4}-\d{1,2}-\d{1,2}/.test(s)) return parseDate(s.slice(0, 10), "YYYY-MM-DD");
  if (/^\d{1,2}\s+[A-Za-z]{3}/.test(s)) return parseDate(s, "DD MMM YYYY");
  if (/^\d{1,2}-\d{1,2}-\d{2,4}$/.test(s)) return parseDate(s, "DD-MM-YYYY");
  if (/^\d{1,2}\/\d{1,2}\/\d{2,4}$/.test(s)) return parseDate(s, "DD/MM/YYYY");
  return null;
}

export function parseAmount(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  let s = String(v).trim();
  if (!s) return null;
  const negative = /^\(.*\)$/.test(s) || /-\s*$/.test(s) || /^-/.test(s) || /\bDR\b/i.test(s);
  s = s.replace(/[()]/g, "").replace(/\b(CR|DR|RM|MYR)\b/gi, "").replace(/[,\s]/g, "").replace(/-$/, "").replace(/^-/, "");
  const n = Number(s);
  if (!Number.isFinite(n)) return null;
  return negative ? -n : n;
}

export function parseBankCsv(text: string, mapping: BankCsvMapping) {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim() });
  const lines: { txnDate: string; description: string; reference: string | null; amount: number; balance: number | null }[] = [];
  const errors: { row: number; error: string }[] = [];
  parsed.data.forEach((row, i) => {
    const date = parseDate(row[mapping.date] ?? "", mapping.dateFormat);
    let amount: number | null;
    if (mapping.amount) amount = parseAmount(row[mapping.amount]);
    else {
      const inn = parseAmount(row[mapping.moneyIn ?? ""]) ?? 0;
      const out = parseAmount(row[mapping.moneyOut ?? ""]) ?? 0;
      amount = Math.abs(inn) - Math.abs(out);
    }
    const description = (row[mapping.description] ?? "").trim();
    if (!date) return errors.push({ row: i + 2, error: `Unrecognised date "${row[mapping.date] ?? ""}"` });
    if (amount === null || amount === 0) return errors.push({ row: i + 2, error: "Missing amount" });
    lines.push({ txnDate: date, description: description || "(no description)", reference: mapping.reference ? (row[mapping.reference] ?? "").trim() || null : null, amount, balance: mapping.balance ? parseAmount(row[mapping.balance]) : null });
  });
  return { lines, errors, headers: parsed.meta.fields ?? [] };
}

export async function importBankStatement(userId: string, bankAccountId: string, text: string, mapping: BankCsvMapping) {
  const { lines, errors } = parseBankCsv(text, mapping);
  if (!lines.length) throw new AccountingError(errors.length ? `No valid rows. First problem: row ${errors[0].row}: ${errors[0].error}` : "The file has no rows");
  const batch = `${localDate()}-${Date.now().toString(36)}`;
  // Identical rows in one statement (two equal transfers on one day) are kept apart by their occurrence number.
  const seen = new Map<string, number>();
  // created_at records the order within the statement (oldest first), so "latest balance" is right when several
  // lines share a date. Many banks export newest-first; that is detected from the first and last dates.
  const newestFirst = lines.length > 1 && lines[0].txnDate > lines[lines.length - 1].txnDate;
  const t0 = Date.now();
  const values = lines.map((l, i) => {
    const base = `${l.txnDate}|${l.amount.toFixed(2)}|${l.description}|${l.reference ?? ""}`;
    const n = (seen.get(base) ?? 0) + 1;
    seen.set(base, n);
    return {
      bankAccountId,
      txnDate: l.txnDate,
      description: l.description.slice(0, 500),
      reference: l.reference,
      amount: l.amount.toFixed(2),
      balance: l.balance === null ? null : l.balance.toFixed(2),
      importBatch: batch,
      dedupeHash: createHash("sha256").update(`${base}|${n}`).digest("hex"),
      createdAt: new Date(t0 + (newestFirst ? lines.length - 1 - i : i)),
    };
  });
  const inserted = await db().insert(schema.bankStatementLines).values(values).onConflictDoNothing().returning({ id: schema.bankStatementLines.id });
  await audit({ userId, action: "accounting.bank.import", entityType: "bank_account", entityId: bankAccountId, summary: `${inserted.length} new, ${values.length - inserted.length} duplicate, ${errors.length} skipped` });
  return { imported: inserted.length, duplicates: values.length - inserted.length, skipped: errors };
}

async function bankGlAccount(bankAccountId: string) {
  const [b] = await db()
    .select({ accountId: schema.bankAccounts.accountId, code: schema.accounts.code, name: schema.bankAccounts.name })
    .from(schema.bankAccounts)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
    .where(eq(schema.bankAccounts.id, bankAccountId))
    .limit(1);
  if (!b) throw new AccountingError("Bank account not found");
  return b;
}

/** A reversed entry and its reversal cancel out and never appear on a bank statement. */
const NOT_REVERSED = sql`je.reversal_of_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entries rv WHERE rv.reversal_of_id = je.id)`;

/** Candidate ledger lines for each unmatched statement line: same bank account, same amount, within ±7 days. */
export async function reconciliationSuggestions(bankAccountId: string) {
  const bank = await bankGlAccount(bankAccountId);
  const rows = (
    await db().execute(sql`
      SELECT s.id AS statement_id, jl.id AS journal_line_id, je.id AS journal_id, je.entry_no, je.entry_date, je.description, ABS(je.entry_date - s.txn_date) AS days_apart
      FROM bank_statement_lines s
      JOIN journal_lines jl ON jl.account_id = ${bank.accountId} AND (jl.debit - jl.credit) = s.amount
      JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND ${NOT_REVERSED}
      WHERE s.bank_account_id = ${bankAccountId} AND s.status = 'unmatched'
        AND ABS(je.entry_date - s.txn_date) <= 7
        AND NOT EXISTS (SELECT 1 FROM bank_statement_lines m WHERE m.matched_journal_line_id = jl.id)
      ORDER BY s.txn_date, days_apart
    `)
  ).rows as { statement_id: string; journal_line_id: string; journal_id: string; entry_no: string; entry_date: string; description: string; days_apart: number }[];
  const byStatement = new Map<string, typeof rows>();
  for (const r of rows) byStatement.set(r.statement_id, [...(byStatement.get(r.statement_id) ?? []), r]);
  return byStatement;
}

export async function matchStatementLine(userId: string, statementLineId: string, journalLineId: string) {
  return db().transaction(async (tx) => {
    const [s] = await tx.select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.id, statementLineId)).for("update").limit(1);
    if (!s) throw new AccountingError("Statement line not found");
    if (s.status !== "unmatched") throw new AccountingError("This statement line is already reconciled");
    const bank = await bankGlAccount(s.bankAccountId);
    const [jl] = await tx.select().from(schema.journalLines).where(eq(schema.journalLines.id, journalLineId)).limit(1);
    if (!jl || jl.accountId !== bank.accountId) throw new AccountingError("That ledger line is not on this bank account");
    if (toSen(jl.debit) - toSen(jl.credit) !== toSen(s.amount)) throw new AccountingError("Amounts differ; record the difference as a separate entry first");
    const [taken] = await tx.select({ id: schema.bankStatementLines.id }).from(schema.bankStatementLines).where(eq(schema.bankStatementLines.matchedJournalLineId, journalLineId)).limit(1);
    if (taken) throw new AccountingError("That ledger line is already matched to another statement line");
    await tx.update(schema.bankStatementLines).set({ status: "matched", matchedJournalLineId: journalLineId, matchedBy: userId, matchedAt: new Date() }).where(eq(schema.bankStatementLines.id, statementLineId));
    await audit({ userId, action: "accounting.bank.match", entityType: "bank_statement_line", entityId: statementLineId, summary: `${s.txnDate} RM ${s.amount}` }, tx);
  });
}

export async function setStatementLineStatus(userId: string, statementLineId: string, status: "unmatched" | "excluded") {
  await db()
    .update(schema.bankStatementLines)
    .set({ status, matchedJournalLineId: null, matchedBy: status === "excluded" ? userId : null, matchedAt: status === "excluded" ? new Date() : null })
    .where(eq(schema.bankStatementLines.id, statementLineId));
  await audit({ userId, action: `accounting.bank.${status === "excluded" ? "exclude" : "unmatch"}`, entityType: "bank_statement_line", entityId: statementLineId });
}

/**
 * Books a statement line that has no ledger entry yet (bank charges, a gateway payout, interest) against
 * one or more accounts, then reconciles it. Example payout of RM 980 from Stripe with RM 20 fees:
 * lines [{1020, 1000}, {6200, -20}] → Dr Bank 980, Dr Fees 20, Cr Gateway clearing 1,000.
 */
export async function bookStatementLine(userId: string, statementLineId: string, input: { description: string; lines: { accountCode: string; amount: number }[] }) {
  return db().transaction(async (tx) => {
    const [s] = await tx.select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.id, statementLineId)).for("update").limit(1);
    if (!s) throw new AccountingError("Statement line not found");
    if (s.status !== "unmatched") throw new AccountingError("This statement line is already reconciled");
    const bank = await bankGlAccount(s.bankAccountId);
    const amountSen = toSen(s.amount);
    const parts = input.lines.map((l) => ({ code: l.accountCode, sen: toSen(l.amount) }));
    for (const p of parts) {
      if (p.code === ACC.payable) throw new AccountingError("Record supplier payments under Purchasing → Payments, then match this statement line to the payment");
      if (p.code === ACC.receivable) throw new AccountingError("Customer receipts post from Shopify; match this statement line to the gateway payout instead");
      if (CONTROL_ACCOUNTS.includes(p.code)) throw new AccountingError(`Account ${p.code} is a control account and can only be changed by its own documents`);
    }
    const assetCodes = await fixedAssetCodes(tx, parts.map((p) => p.code));
    if (assetCodes.length) throw new AccountingError(FIXED_ASSET_ACCOUNT_MESSAGE(assetCodes[0]));
    const sum = parts.reduce((a, p) => a + p.sen, 0);
    if (sum !== amountSen) throw new AccountingError(`The allocation (RM ${fromSen(sum)}) must equal the statement amount (RM ${s.amount})`);
    // Money in: Dr bank, Cr the other accounts. A negative part flips side (e.g. fees deducted from a payout).
    const glLines = [
      amountSen > 0 ? { account: bank.code, debit: amountSen } : { account: bank.code, credit: -amountSen },
      ...parts.map((p) => (p.sen > 0 ? { account: p.code, credit: p.sen } : { account: p.code, debit: -p.sen })),
    ];
    const entry = await postEntry(tx, { date: s.txnDate, description: `Bank: ${input.description || s.description}`, sourceType: "bank_statement", sourceId: s.id, lines: glLines, userId });
    if (!entry) throw new AccountingError("Nothing to post");
    const [bankLine] = await tx
      .select({ id: schema.journalLines.id })
      .from(schema.journalLines)
      .where(and(eq(schema.journalLines.journalEntryId, entry.id), eq(schema.journalLines.accountId, bank.accountId)))
      .limit(1);
    await tx.update(schema.bankStatementLines).set({ status: "matched", matchedJournalLineId: bankLine.id, matchedBy: userId, matchedAt: new Date() }).where(eq(schema.bankStatementLines.id, s.id));
    await audit({ userId, action: "accounting.bank.book", entityType: "bank_statement_line", entityId: s.id, summary: `${entry.entryNo} RM ${s.amount}` }, tx);
    return entry;
  });
}

/** Statement vs ledger balance for a bank account, with unreconciled items on each side. */
export async function reconciliationSummary(bankAccountId: string, asOf = localDate()) {
  const bank = await bankGlAccount(bankAccountId);
  const [r] = (
    await db().execute(sql`
      SELECT
        COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
                  WHERE jl.account_id = ${bank.accountId} AND je.status = 'posted' AND je.entry_date <= ${asOf}), 0) AS ledger_balance,
        (SELECT balance FROM bank_statement_lines WHERE bank_account_id = ${bankAccountId} AND txn_date <= ${asOf} AND balance IS NOT NULL ORDER BY txn_date DESC, created_at DESC LIMIT 1) AS statement_balance,
        (SELECT COUNT(*) FROM bank_statement_lines WHERE bank_account_id = ${bankAccountId} AND status = 'unmatched')::int AS unmatched_statement,
        COALESCE((SELECT SUM(amount) FROM bank_statement_lines WHERE bank_account_id = ${bankAccountId} AND status = 'unmatched'), 0) AS unmatched_statement_amount,
        (SELECT COUNT(*) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
          WHERE jl.account_id = ${bank.accountId} AND je.status = 'posted' AND je.entry_date <= ${asOf} AND ${NOT_REVERSED}
            AND NOT EXISTS (SELECT 1 FROM bank_statement_lines s WHERE s.matched_journal_line_id = jl.id))::int AS unmatched_ledger
    `)
  ).rows as Record<string, string | number | null>[];
  return {
    account: bank,
    asOf,
    ledgerBalance: Number(r.ledger_balance),
    statementBalance: r.statement_balance === null ? null : Number(r.statement_balance),
    unmatchedStatementLines: Number(r.unmatched_statement),
    unmatchedStatementAmount: Number(r.unmatched_statement_amount),
    unmatchedLedgerLines: Number(r.unmatched_ledger),
  };
}

/* ───────────────────────────── Receivables ───────────────────────────── */

/**
 * Customer receivables: counted orders whose payment is not yet complete (e.g. bank deposits awaiting
 * transfer). Outstanding = current order total − amount received.
 */
export async function receivables() {
  const rows = (
    await db().execute(sql`
      SELECT o.id, o.order_number, o.processed_at, o.financial_status, o.payment_gateways, o.current_total, o.amount_received,
             (o.current_total - o.amount_received) AS outstanding, CURRENT_DATE - (o.processed_at AT TIME ZONE 'Asia/Kuala_Lumpur')::date AS age_days,
             NULLIF(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), '') AS customer, o.customer_id
      FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
      WHERE NOT o.is_excluded AND o.cancelled_at IS NULL AND (o.current_total - o.amount_received) > 0.009
      ORDER BY o.processed_at
    `)
  ).rows as Record<string, string | number | string[] | null>[];
  return rows.map((r) => ({
    orderId: r.id as string,
    orderNumber: r.order_number as string,
    processedAt: r.processed_at as string,
    financialStatus: r.financial_status as string | null,
    gateway: ((r.payment_gateways as string[]) ?? [])[0] ?? null,
    total: Number(r.current_total),
    received: Number(r.amount_received),
    outstanding: Number(r.outstanding),
    ageDays: Number(r.age_days),
    customer: (r.customer as string | null) ?? "Guest / unknown",
    customerId: (r.customer_id as string | null) ?? null,
  }));
}

/* ───────────────────────────── SST ───────────────────────────── */

/**
 * Sales tax collected per Shopify tax line for a period (tax on orders placed, less tax refunded in the period).
 * Shopify computes the tax; the ERP does not recalculate it. For the SST-02 return, confirm figures and
 * taxable-goods classification with your tax adviser.
 */
export async function sstSummary(p: Period) {
  const { from, to } = periodBounds(p);
  const company = await getSettings("company");
  const acc = await getSettings("accounting");
  const collected = (
    await db().execute(sql`
      SELECT t.title, t.rate, COUNT(DISTINCT o.id)::int AS orders, SUM(t.amount) AS tax
      FROM order_tax_lines t JOIN orders o ON o.id = t.order_id
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded
      GROUP BY t.title, t.rate ORDER BY t.title
    `)
  ).rows as { title: string; rate: string | null; orders: number; tax: string }[];
  const [refunded] = (
    await db().execute(sql`
      SELECT COALESCE(SUM(r.tax_refunded), 0) AS tax FROM order_refunds r JOIN orders o ON o.id = r.order_id
      WHERE r.refunded_at >= ${from} AND r.refunded_at < ${to} AND NOT o.is_excluded
    `)
  ).rows as { tax: string }[];
  const [taxable] = (
    await db().execute(sql`
      SELECT COALESCE(SUM(o.net_sales), 0) AS net_sales, COALESCE(SUM(o.net_sales) FILTER (WHERE o.total_tax > 0), 0) AS taxed_sales
      FROM orders o WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded
    `)
  ).rows as { net_sales: string; taxed_sales: string }[];
  const totalCollected = collected.reduce((a, c) => a + Number(c.tax), 0);
  return {
    period: p,
    sstRegistered: acc.sstRegistered,
    sstNo: company.sstNo || null,
    lines: collected.map((c) => ({ title: c.title, rate: c.rate === null ? null : Number(c.rate), orders: c.orders, tax: Number(c.tax) })),
    taxCollected: Math.round(totalCollected * 100) / 100,
    taxRefunded: Number(refunded.tax),
    netTax: Math.round((totalCollected - Number(refunded.tax)) * 100) / 100,
    netSales: Number(taxable.net_sales),
    taxedSales: Number(taxable.taxed_sales),
    note: acc.sstRegistered
      ? "Figures are tax charged by Shopify. Verify classification and rates with your tax adviser before filing SST-02."
      : "The business is marked as not SST-registered in Settings → Business rules. Shopify charged no tax unless the lines above show otherwise.",
  };
}

/* ───────────────────────────── LHDN e-Invoice (MyInvois) preparation ───────────────────────────── */

/**
 * Builds e-Invoice payloads in the MyInvois field structure (supplier, buyer, lines, tax) and stores them
 * as drafts. SUBMISSION IS NOT PERFORMED: it requires the company's MyInvois onboarding (taxpayer client
 * ID/secret and a digital certificate) — see docs/INTEGRATIONS.md. Export the JSON for your e-Invoice
 * provider or accountant, or add a submission adapter once onboarding is complete.
 *
 * - Consolidated invoice (B2C): one per month for orders where the buyer did not request an e-Invoice,
 *   buyer TIN "EI00000000010" (General Public) and classification "004", per LHDN guidance.
 * - Individual invoice: for an order whose customer has a TIN recorded.
 */
const GENERAL_PUBLIC_TIN = "EI00000000010";

async function supplierParty() {
  const c = await getSettings("company");
  const missing = [!c.tin && "TIN", !c.registrationNo && "registration no.", !c.msicCode && "MSIC code", !c.address && "address"].filter(Boolean);
  return {
    party: { name: c.legalName, tin: c.tin, registrationNo: c.registrationNo, sstNo: c.sstNo || "NA", msicCode: c.msicCode, businessActivity: c.businessActivity, address: c.address, email: c.email, phone: c.phone },
    missing: missing as string[],
  };
}

const taxType = (rate: number, sstRegistered: boolean) => (!sstRegistered || rate === 0 ? "06" : "01"); // 01 sales tax, 06 not applicable

export async function prepareConsolidatedEinvoice(userId: string, year: number, month: number) {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const end = addDays(month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`, -1);
  const { from, to } = periodBounds({ start, end });
  const { sstRegistered } = await getSettings("accounting");
  const orders = (
    await db().execute(sql`
      SELECT o.id, o.order_number, o.net_sales, o.shipping_income, o.total_tax, o.current_total
      FROM orders o LEFT JOIN customers c ON c.id = o.customer_id
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded AND o.cancelled_at IS NULL
        AND (c.tax_id IS NULL OR c.tax_id = '')
      ORDER BY o.processed_at
    `)
  ).rows as { id: string; order_number: string; net_sales: string; shipping_income: string; total_tax: string; current_total: string }[];
  if (!orders.length) throw new AccountingError("No B2C orders in that month");
  const sup = await supplierParty();
  const lines = orders.map((o, i) => {
    const excl = Number(o.net_sales) + Number(o.shipping_income);
    const tax = Number(o.total_tax);
    return {
      id: i + 1,
      classification: "004",
      description: `Receipt ${o.order_number}`,
      quantity: 1,
      unitPrice: Math.round(excl * 100) / 100,
      subtotal: Math.round(excl * 100) / 100,
      taxType: taxType(tax, sstRegistered),
      taxAmount: tax,
      totalExcludingTax: Math.round(excl * 100) / 100,
    };
  });
  const payload = {
    format: "MyInvois-v1.1-structure",
    invoiceTypeCode: "01",
    issueDate: localDate(),
    currency: "MYR",
    billingPeriod: { start, end, frequency: "Monthly" },
    supplier: sup.party,
    buyer: { name: "General Public", tin: GENERAL_PUBLIC_TIN, registrationNo: "NA", sstNo: "NA", address: "NA", phone: "NA" },
    lines,
    totals: {
      totalExcludingTax: Math.round(lines.reduce((a, l) => a + l.totalExcludingTax, 0) * 100) / 100,
      totalTax: Math.round(lines.reduce((a, l) => a + l.taxAmount, 0) * 100) / 100,
    },
    sourceOrders: orders.map((o) => o.order_number),
  };
  const status = sup.missing.length ? "draft" : "ready";
  const [doc] = await db()
    .insert(schema.einvoiceDocuments)
    .values({ documentType: "consolidated_invoice", sourceType: "month", sourceId: start.slice(0, 7), periodStart: start, periodEnd: end, payload, status, error: sup.missing.length ? `Company ${sup.missing.join(", ")} missing in Settings → Company` : null })
    .onConflictDoUpdate({ target: [schema.einvoiceDocuments.documentType, schema.einvoiceDocuments.sourceType, schema.einvoiceDocuments.sourceId], set: { payload, status, error: sup.missing.length ? `Company ${sup.missing.join(", ")} missing in Settings → Company` : null } })
    .returning();
  await audit({ userId, action: "accounting.einvoice.prepare", entityType: "einvoice_document", entityId: doc.id, summary: `Consolidated ${start.slice(0, 7)}: ${orders.length} orders` });
  return doc;
}

export async function prepareOrderEinvoice(userId: string, orderId: string) {
  const { sstRegistered } = await getSettings("accounting");
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
  if (!o) throw new AccountingError("Order not found");
  if (o.isExcluded) throw new AccountingError("Excluded orders (test or cancelled before payment) do not get e-Invoices");
  const [c] = o.customerId ? await db().select().from(schema.customers).where(eq(schema.customers.id, o.customerId)).limit(1) : [];
  if (!c?.taxId) throw new AccountingError("The customer has no TIN recorded. Add it on the customer record, or include the order in the monthly consolidated e-Invoice.");
  const lines = await db().select().from(schema.orderLines).where(and(eq(schema.orderLines.orderId, orderId), sql`${schema.orderLines.quantity} > 0`));
  const sup = await supplierParty();
  const payload = {
    format: "MyInvois-v1.1-structure",
    invoiceTypeCode: "01",
    issueDate: localDate(),
    currency: o.currency,
    supplier: sup.party,
    buyer: { name: [c.firstName, c.lastName].filter(Boolean).join(" "), tin: c.taxId, email: c.email, phone: c.phone, address: [c.city, c.state, c.postcode, c.country].filter(Boolean).join(", ") },
    reference: o.orderNumber,
    lines: [
      ...lines.map((l, i) => ({
        id: i + 1,
        classification: "022",
        description: [l.title, l.variantTitle].filter(Boolean).join(" — "),
        quantity: l.quantity,
        unitPrice: Number(l.unitPrice),
        discount: Number(l.discountAmount),
        subtotal: Number(l.netAmount),
        taxType: taxType(Number(l.taxAmount), sstRegistered),
        taxAmount: Number(l.taxAmount),
      })),
      ...(Number(o.shippingIncome) > 0 ? [{ id: lines.length + 1, classification: "022", description: "Shipping", quantity: 1, unitPrice: Number(o.shippingIncome), discount: 0, subtotal: Number(o.shippingIncome), taxType: "06", taxAmount: 0 }] : []),
    ],
    totals: { totalExcludingTax: Number(o.netSales) + Number(o.shippingIncome), totalTax: Number(o.totalTax), totalPayable: Number(o.currentTotal) },
  };
  const status = sup.missing.length ? "draft" : "ready";
  const error = sup.missing.length ? `Company ${sup.missing.join(", ")} missing in Settings → Company` : null;
  const [doc] = await db()
    .insert(schema.einvoiceDocuments)
    .values({ documentType: "invoice", sourceType: "order", sourceId: o.id, payload, status, error })
    .onConflictDoUpdate({ target: [schema.einvoiceDocuments.documentType, schema.einvoiceDocuments.sourceType, schema.einvoiceDocuments.sourceId], set: { payload, status, error } })
    .returning();
  await audit({ userId, action: "accounting.einvoice.prepare", entityType: "einvoice_document", entityId: doc.id, summary: `Invoice for ${o.orderNumber}` });
  return doc;
}


/* ───────────────────────────── Catch-up posting ───────────────────────────── */

/**
 * Posts counted Shopify orders in a period that have no ledger entry yet (auto-posting was off, or a posting
 * failed during sync). Each order posts in its own transaction, so one bad order does not block the rest.
 */
export async function postUnpostedOrders(userId: string, p: Period, limit = 2000) {
  const { postShopifyOrder } = await import("./sales-posting");
  const { from, to } = periodBounds(p);
  const ids = (
    await db().execute(sql`
      SELECT o.id, o.order_number FROM orders o
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded AND o.shopify_id IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'shopify_order' AND je.source_id = o.shopify_id AND je.status = 'posted')
      ORDER BY o.processed_at LIMIT ${limit}
    `)
  ).rows as { id: string; order_number: string }[];
  let posted = 0;
  const failed: { order: string; error: string }[] = [];
  for (const o of ids) {
    try {
      await db().transaction((tx) => postShopifyOrder(tx, o.id, { userId }));
      posted++;
    } catch (err) {
      failed.push({ order: o.order_number, error: err instanceof Error ? err.message : String(err) });
    }
  }
  // Stock changes made in Shopify are posted by day; catch up any day that is out of step (all dates).
  const { postShopifyStockDifferences } = await import("./stock-posting");
  const stock = await postShopifyStockDifferences(userId);
  await audit({ userId, action: "accounting.orders.post", summary: `${p.start} to ${p.end}: ${posted} posted, ${failed.length} failed; Shopify stock days posted: ${stock.posted}` });
  return { posted, failed, stockDaysPosted: stock.posted };
}
