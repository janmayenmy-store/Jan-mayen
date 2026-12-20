/**
 * Bank reconciliation statement as at a date: the balance per the bank statement agreed to the balance per the
 * ledger, through the items that are in one and not yet in the other.
 *
 *   Balance per bank statement
 *   + deposits in transit       ledger receipts dated on or before the date, not yet on the statement
 *   − unpresented payments      ledger payments dated on or before the date, not yet on the statement
 *   = adjusted bank balance
 *
 *   Balance per ledger
 *   + statement items not yet in the ledger (bank charges, interest, receipts not recorded)
 *   = adjusted ledger balance
 *
 * The two adjusted balances agree when everything is accounted for. "On the statement" means matched to a
 * statement line dated on or before the date, so a payment matched to a later line is still unpresented.
 * An entry and its reversal that are both outstanding cancel and are left out.
 *
 * The statement balance comes from the imported statement's running balance; when the import has none, the
 * user enters it from the bank statement. It is never worked out from the lines.
 */
import { eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { formatDate } from "@/lib/dates";
import type { ReportDoc, Sheet } from "@/lib/export";
import { DomainError } from "@/lib/errors";
import { sourceHref, SOURCE_LABEL } from "./accounting-queries";

export class BankRecError extends DomainError {}

export type OutstandingLedgerItem = { lineId: string; entryId: string; entryNo: string; date: string; description: string; source: string; href: string | null; amount: number };
export type StatementOnlyItem = { id: string; date: string; description: string; reference: string | null; amount: number; status: "unmatched" | "matched"; matchedEntryNo: string | null; matchedEntryDate: string | null };

const r2 = (n: number) => Math.round(n * 100) / 100;

export async function bankReconciliationStatement(bankAccountId: string, asOf: string, statementBalanceOverride?: number | null) {
  const [bank] = await db()
    .select({ id: schema.bankAccounts.id, name: schema.bankAccounts.name, bankName: schema.bankAccounts.bankName, accountNo: schema.bankAccounts.accountNoMasked, currency: schema.bankAccounts.currency, accountId: schema.bankAccounts.accountId, code: schema.accounts.code, accountName: schema.accounts.name })
    .from(schema.bankAccounts)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
    .where(eq(schema.bankAccounts.id, bankAccountId))
    .limit(1);
  if (!bank) throw new BankRecError("Bank account not found");

  const [balances, outstanding, statementOnly, excluded] = await Promise.all([
    db().execute(sql`
      SELECT
        COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
                  WHERE jl.account_id = ${bank.accountId} AND je.status = 'posted' AND je.entry_date <= ${asOf}), 0) AS ledger,
        (SELECT balance FROM bank_statement_lines WHERE bank_account_id = ${bankAccountId} AND txn_date <= ${asOf} AND balance IS NOT NULL
          ORDER BY txn_date DESC, created_at DESC LIMIT 1) AS statement,
        (SELECT to_char(MAX(txn_date), 'YYYY-MM-DD') FROM bank_statement_lines WHERE bank_account_id = ${bankAccountId} AND txn_date <= ${asOf}) AS last_line,
        (SELECT COUNT(*) FROM bank_statement_lines WHERE bank_account_id = ${bankAccountId})::int AS lines`),
    db().execute(sql`
      WITH open AS (
        SELECT jl.id AS line_id, je.id AS entry_id, je.entry_no, to_char(je.entry_date, 'YYYY-MM-DD') AS d, je.description, je.source_type, je.source_id,
               je.reversal_of_id, (jl.debit - jl.credit) AS amount,
               CASE je.source_type
                 WHEN 'shopify_order' THEN (SELECT o.id FROM orders o WHERE o.shopify_id = je.source_id LIMIT 1)
                 WHEN 'shopify_refund' THEN (SELECT r.order_id FROM order_refunds r WHERE r.shopify_id = je.source_id LIMIT 1)
                 WHEN 'shopify_transaction' THEN (SELECT t.order_id FROM order_transactions t WHERE t.shopify_id = je.source_id LIMIT 1)
                 ELSE NULL END AS order_id
        FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
        WHERE jl.account_id = ${bank.accountId} AND je.status = 'posted' AND je.entry_date <= ${asOf}
          AND NOT EXISTS (SELECT 1 FROM bank_statement_lines s WHERE s.matched_journal_line_id = jl.id AND s.txn_date <= ${asOf})
      )
      SELECT o.* FROM open o
      WHERE NOT EXISTS (SELECT 1 FROM open p WHERE (p.entry_id = o.reversal_of_id OR p.reversal_of_id = o.entry_id) AND p.amount = -o.amount)
      ORDER BY o.d, o.entry_no`),
    db().execute(sql`
      SELECT s.id, to_char(s.txn_date, 'YYYY-MM-DD') AS d, s.description, s.reference, s.amount, s.status, je.entry_no, to_char(je.entry_date, 'YYYY-MM-DD') AS entry_date
      FROM bank_statement_lines s
      LEFT JOIN journal_lines jl ON jl.id = s.matched_journal_line_id LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE s.bank_account_id = ${bankAccountId} AND s.txn_date <= ${asOf}
        AND (s.status = 'unmatched' OR (s.status = 'matched' AND (je.id IS NULL OR je.entry_date > ${asOf})))
      ORDER BY s.txn_date, s.created_at`),
    db().execute(sql`
      SELECT COUNT(*)::int AS n, COALESCE(SUM(amount), 0) AS amount FROM bank_statement_lines
      WHERE bank_account_id = ${bankAccountId} AND txn_date <= ${asOf} AND status = 'excluded'`),
  ]);

  const b = balances.rows[0] as { ledger: string; statement: string | null; last_line: string | null; lines: number };
  const imported = b.statement === null ? null : Number(b.statement);
  const statementBalance = statementBalanceOverride ?? imported;
  const items: OutstandingLedgerItem[] = (outstanding.rows as Record<string, string>[]).map((x) => ({
    lineId: x.line_id,
    entryId: x.entry_id,
    entryNo: x.entry_no,
    date: x.d,
    description: x.description,
    source: SOURCE_LABEL[x.source_type] ?? x.source_type,
    href: sourceHref(x.source_type, x.source_id, x.order_id),
    amount: Number(x.amount),
  }));
  const deposits = items.filter((i) => i.amount > 0);
  const payments = items.filter((i) => i.amount < 0);
  const onlyOnStatement: StatementOnlyItem[] = (statementOnly.rows as Record<string, string | null>[]).map((x) => ({
    id: x.id!,
    date: x.d!,
    description: x.description!,
    reference: x.reference,
    amount: Number(x.amount),
    status: x.status as "unmatched" | "matched",
    matchedEntryNo: x.entry_no,
    matchedEntryDate: x.entry_date,
  }));
  const sum = (xs: { amount: number }[]) => r2(xs.reduce((t, x) => t + x.amount, 0));
  const depositsInTransit = sum(deposits);
  const unpresentedPayments = sum(payments);
  const notInLedger = sum(onlyOnStatement);
  const ledgerBalance = r2(Number(b.ledger));
  const adjustedLedger = r2(ledgerBalance + notInLedger);
  const adjustedBank = statementBalance === null ? null : r2(statementBalance + depositsInTransit + unpresentedPayments);
  const ex = excluded.rows[0] as { n: number; amount: string };
  return {
    bank,
    asOf,
    statementBalance,
    statementBalanceSource: statementBalanceOverride != null ? ("entered" as const) : imported !== null ? ("imported" as const) : ("missing" as const),
    importedStatementBalance: imported,
    lastStatementLine: b.last_line,
    statementLines: b.lines,
    deposits,
    payments,
    depositsInTransit,
    unpresentedPayments,
    adjustedBank,
    ledgerBalance,
    onlyOnStatement,
    notInLedger,
    adjustedLedger,
    difference: adjustedBank === null ? null : r2(adjustedBank - adjustedLedger),
    excludedLines: ex.n,
    excludedAmount: Number(ex.amount),
  };
}

export type BankRec = Awaited<ReturnType<typeof bankReconciliationStatement>>;

export async function bankReconciliationDoc(bankAccountId: string, asOf: string, statementBalance?: number | null): Promise<ReportDoc> {
  const r = await bankReconciliationStatement(bankAccountId, asOf, statementBalance);
  const summary: Sheet = {
    name: "Reconciliation",
    columns: [
      { key: "label", label: "", width: 48 },
      { key: "amount", label: "RM", format: "money" },
    ],
    rows: [
      { label: `Balance per bank statement at ${formatDate(asOf)}${r.statementBalanceSource === "entered" ? " (entered)" : ""}`, amount: r.statementBalance, kind: "heading" },
      { label: `Add: deposits in transit (${r.deposits.length})`, amount: r.depositsInTransit },
      { label: `Less: unpresented payments (${r.payments.length})`, amount: r.unpresentedPayments },
      { label: "Adjusted bank balance", amount: r.adjustedBank, kind: "total" },
      { label: `Balance per ledger, ${r.bank.code} ${r.bank.accountName}`, amount: r.ledgerBalance, kind: "heading" },
      { label: `Add/(less): statement items not yet in the ledger (${r.onlyOnStatement.length})`, amount: r.notInLedger },
      { label: "Adjusted ledger balance", amount: r.adjustedLedger, kind: "total" },
      { label: "Difference", amount: r.difference, kind: "total" },
    ],
  };
  const ledgerSheet = (name: string, xs: OutstandingLedgerItem[]): Sheet => ({
    name,
    columns: [
      { key: "date", label: "Date", format: "date" },
      { key: "entryNo", label: "Entry", width: 16 },
      { key: "source", label: "Source", width: 18 },
      { key: "description", label: "Description", width: 48 },
      { key: "amount", label: "RM", format: "money" },
    ],
    rows: xs.map((x) => ({ date: x.date, entryNo: x.entryNo, source: x.source, description: x.description, amount: x.amount })),
    pdfRows: 400,
  });
  const notes = [
    "Management reconciliation from the ERP ledger and the imported bank statement lines.",
    r.statementBalanceSource === "missing"
      ? "No statement balance: the imported statement lines have no running balance. Enter the closing balance from the bank statement to complete the reconciliation."
      : r.statementBalanceSource === "entered"
        ? `The statement balance was entered by hand${r.importedStatementBalance !== null ? `; the imported statement shows RM ${r.importedStatementBalance.toFixed(2)}` : ""}.`
        : `The statement balance is the running balance on the last imported line dated on or before ${formatDate(asOf)}${r.lastStatementLine && r.lastStatementLine !== asOf ? ` (${formatDate(r.lastStatementLine)})` : ""}.`,
    ...(r.excludedLines ? [`${r.excludedLines} statement line(s) totalling RM ${r.excludedAmount.toFixed(2)} are marked as excluded (accounted for elsewhere) and are not listed as reconciling items.`] : []),
    ...(r.difference !== null && r.difference !== 0 ? ["The adjusted balances do not agree. Check for statement lines not imported, lines matched to the wrong entry, and excluded lines."] : []),
  ];
  return {
    title: "Bank reconciliation statement",
    subtitle: `${r.bank.name}${r.bank.bankName ? `, ${r.bank.bankName}` : ""}${r.bank.accountNo ? ` ${r.bank.accountNo}` : ""}`,
    meta: [
      { label: "As at", value: formatDate(asOf) },
      { label: "Ledger account", value: `${r.bank.code} ${r.bank.accountName}` },
    ],
    kpis: [
      { label: "Adjusted bank balance", value: r.adjustedBank, format: "money" },
      { label: "Adjusted ledger balance", value: r.adjustedLedger, format: "money" },
      { label: "Difference", value: r.difference, format: "money" },
    ],
    sheets: [
      summary,
      ledgerSheet("Deposits in transit", r.deposits),
      ledgerSheet("Unpresented payments", r.payments),
      {
        name: "Not in ledger",
        columns: [
          { key: "date", label: "Date", format: "date" },
          { key: "description", label: "Description", width: 48 },
          { key: "reference", label: "Reference", width: 18 },
          { key: "note", label: "Status", width: 28 },
          { key: "amount", label: "RM", format: "money" },
        ],
        rows: r.onlyOnStatement.map((x) => ({
          date: x.date,
          description: x.description,
          reference: x.reference ?? "",
          note: x.status === "unmatched" ? "Not matched" : `Matched to ${x.matchedEntryNo ?? "an entry"} dated ${x.matchedEntryDate ? formatDate(x.matchedEntryDate) : "later"}`,
          amount: x.amount,
        })),
        pdfRows: 400,
      },
    ],
    notes,
  };
}
