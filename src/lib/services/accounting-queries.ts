/**
 * Read models for the Accounting screens: journal, chart of accounts, expenses, bank accounts and statement
 * lines, and e-Invoice documents. Postings themselves live in services/ledger.ts and services/accounting.ts.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { likeTerm } from "@/lib/page";

const n = (v: unknown) => Number(v ?? 0);
type Row = Record<string, unknown>;
const rows = async (q: SQL) => (await db().execute(q)).rows as Row[];

export const SOURCE_LABEL: Record<string, string> = {
  manual: "Manual journal",
  shopify_order: "Shopify order",
  shopify_refund: "Shopify refund",
  shopify_transaction: "Shopify payment",
  goods_receipt: "Goods receipt",
  supplier_invoice: "Supplier invoice",
  supplier_payment: "Supplier payment",
  expense: "Expense",
  expense_claim: "Expense claim",
  payroll_run: "Payroll",
  stock_adjustment: "Stock adjustment",
  stock_transfer: "Stock transfer",
  stocktake: "Stocktake",
  bank_statement: "Bank statement",
  opening_inventory: "Opening inventory",
  shopify_stock: "Shopify stock change",
  supplier_credit_note: "Supplier credit note",
  purchase_return: "Purchase return",
  fixed_asset: "Fixed asset",
  depreciation: "Depreciation",
  fx_revaluation: "Exchange revaluation",
  year_end_close: "Year-end close",
};

/**
 * Where an entry came from. Shopify sources are stored by Shopify ID, so they are resolved to the ERP order
 * in SQL (see SOURCE_ORDER_ID) and linked here by that order id.
 */
export function sourceHref(sourceType: string, sourceId: string | null, orderId: string | null): string | null {
  if (orderId) return `/orders/${orderId}`;
  if (!sourceId) return null;
  switch (sourceType) {
    case "goods_receipt":
      return `/purchasing/receipts/${sourceId}`;
    case "supplier_invoice":
      return `/purchasing/invoices/${sourceId}`;
    case "supplier_payment":
      return `/purchasing/payments/${sourceId}`;
    case "supplier_credit_note":
      return `/purchasing/credit-notes/${sourceId}`;
    case "purchase_return":
      return `/purchasing/returns/${sourceId}`;
    case "fixed_asset":
      return `/accounting/assets/${sourceId}`;
    case "expense":
      return `/accounting/expenses?q=${encodeURIComponent(sourceId)}`;
    case "expense_claim":
      return `/hr/claims`;
    case "payroll_run":
      return `/hr/payroll/${sourceId}`;
    case "stock_adjustment":
      return `/inventory/adjustments/${sourceId}`;
    case "stock_transfer":
      return `/inventory/transfers/${sourceId}`;
    case "stocktake":
      return `/inventory/stocktakes/${sourceId}`;
    default:
      return null;
  }
}

const SOURCE_ORDER_ID = sql`CASE je.source_type
  WHEN 'shopify_order' THEN (SELECT o.id FROM orders o WHERE o.shopify_id = je.source_id LIMIT 1)
  WHEN 'shopify_refund' THEN (SELECT r.order_id FROM order_refunds r WHERE r.shopify_id = je.source_id LIMIT 1)
  WHEN 'shopify_transaction' THEN (SELECT t.order_id FROM order_transactions t WHERE t.shopify_id = je.source_id LIMIT 1)
  ELSE NULL END`;

/* ───────────── Journal ───────────── */

export type JournalFilter = { from?: string; to?: string; source?: string; account?: string; q?: string; page?: number; pageSize?: number };

export async function listJournal(f: JournalFilter) {
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const conds: SQL[] = [sql`TRUE`];
  if (f.from) conds.push(sql`je.entry_date >= ${f.from}`);
  if (f.to) conds.push(sql`je.entry_date <= ${f.to}`);
  if (f.source) conds.push(sql`je.source_type = ${f.source}`);
  if (f.account) conds.push(sql`EXISTS (SELECT 1 FROM journal_lines x JOIN accounts a ON a.id = x.account_id WHERE x.journal_entry_id = je.id AND a.code = ${f.account})`);
  if (f.q?.trim()) {
    const t = likeTerm(f.q.trim());
    conds.push(sql`(je.entry_no ILIKE ${t} OR je.description ILIKE ${t})`);
  }
  const data = await rows(sql`
    SELECT je.id, je.entry_no, je.entry_date, je.description, je.source_type, je.source_id, je.status, je.reversal_of_id, je.created_at,
           u.name AS user_name,
           (SELECT SUM(jl.debit) FROM journal_lines jl WHERE jl.journal_entry_id = je.id) AS amount,
           ${f.account ? sql`(SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id WHERE jl.journal_entry_id = je.id AND a.code = ${f.account})` : sql`NULL`} AS account_net,
           EXISTS (SELECT 1 FROM journal_entries rv WHERE rv.reversal_of_id = je.id) AS reversed,
           ${SOURCE_ORDER_ID} AS order_id,
           COUNT(*) OVER() AS total
    FROM journal_entries je LEFT JOIN users u ON u.id = je.created_by
    WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY je.entry_date DESC, je.entry_no DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
  `);
  return {
    page,
    pageSize,
    total: data.length ? n(data[0].total) : 0,
    rows: data.map((r) => ({
      id: r.id as string,
      entryNo: r.entry_no as string,
      date: r.entry_date as string,
      description: r.description as string,
      sourceType: r.source_type as string,
      sourceId: (r.source_id as string | null) ?? null,
      orderId: (r.order_id as string | null) ?? null,
      status: r.status as string,
      isReversal: Boolean(r.reversal_of_id),
      reversed: Boolean(r.reversed),
      amount: n(r.amount),
      accountNet: r.account_net === null ? null : n(r.account_net),
      user: (r.user_name as string | null) ?? null,
    })),
  };
}

export async function journalSources() {
  return (await rows(sql`SELECT source_type, COUNT(*)::int AS n FROM journal_entries GROUP BY 1 ORDER BY 1`)).map((r) => ({ value: r.source_type as string, count: n(r.n) }));
}

export async function journalDetail(id: string) {
  const [e] = await rows(sql`
    SELECT je.*, u.name AS user_name, ${SOURCE_ORDER_ID} AS order_id,
           (SELECT o.order_number FROM orders o WHERE o.id = ${SOURCE_ORDER_ID}) AS order_number,
           (SELECT r.id FROM journal_entries r WHERE r.reversal_of_id = je.id LIMIT 1) AS reversed_by_id,
           (SELECT r.entry_no FROM journal_entries r WHERE r.reversal_of_id = je.id LIMIT 1) AS reversed_by_no,
           (SELECT o.entry_no FROM journal_entries o WHERE o.id = je.reversal_of_id) AS reversal_of_no
    FROM journal_entries je LEFT JOIN users u ON u.id = je.created_by
    WHERE je.id = ${id}
  `);
  if (!e) return null;
  const lines = await rows(sql`
    SELECT jl.id, a.code, a.name, a.type, jl.debit, jl.credit, jl.description, jl.tax_code,
           s.name AS supplier, jl.customer_id,
           (SELECT bs.id FROM bank_statement_lines bs WHERE bs.matched_journal_line_id = jl.id LIMIT 1) AS statement_line_id
    FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id LEFT JOIN suppliers s ON s.id = jl.supplier_id
    WHERE jl.journal_entry_id = ${id}
    ORDER BY (jl.debit > 0) DESC, a.code
  `);
  return {
    id,
    entryNo: e.entry_no as string,
    date: e.entry_date as string,
    description: e.description as string,
    sourceType: e.source_type as string,
    sourceId: (e.source_id as string | null) ?? null,
    sourceEvent: e.source_event as string,
    orderId: (e.order_id as string | null) ?? null,
    orderNumber: (e.order_number as string | null) ?? null,
    status: e.status as string,
    createdAt: new Date(e.created_at as string),
    user: (e.user_name as string | null) ?? null,
    reversalOf: e.reversal_of_id ? { id: e.reversal_of_id as string, entryNo: e.reversal_of_no as string } : null,
    reversedBy: e.reversed_by_id ? { id: e.reversed_by_id as string, entryNo: e.reversed_by_no as string } : null,
    lines: lines.map((l) => ({
      id: l.id as string,
      code: l.code as string,
      name: l.name as string,
      debit: n(l.debit),
      credit: n(l.credit),
      description: (l.description as string | null) ?? null,
      taxCode: (l.tax_code as string | null) ?? null,
      supplier: (l.supplier as string | null) ?? null,
      hasCustomer: Boolean(l.customer_id),
      reconciled: Boolean(l.statement_line_id),
    })),
  };
}

/* ───────────── Chart of accounts ───────────── */

export const ACCOUNT_TYPES = ["asset", "liability", "equity", "income", "expense"] as const;

export async function chartOfAccounts(asOf = localDate()) {
  const data = await rows(sql`
    SELECT a.id, a.code, a.name, a.type, a.subtype, a.cash_flow_category, a.description, a.is_system, a.is_active,
           COALESCE(SUM(jl.debit - jl.credit) FILTER (WHERE je.status = 'posted' AND je.entry_date <= ${asOf}), 0) AS net,
           COUNT(jl.id) FILTER (WHERE je.status = 'posted') AS lines
    FROM accounts a
    LEFT JOIN journal_lines jl ON jl.account_id = a.id
    LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id
    GROUP BY a.id ORDER BY a.code
  `);
  return data.map((r) => {
    const net = n(r.net);
    const type = r.type as (typeof ACCOUNT_TYPES)[number];
    // Shown on each account's natural side: debit for assets and expenses, credit otherwise.
    const balance = type === "asset" || type === "expense" ? net : -net;
    return {
      id: r.id as string,
      code: r.code as string,
      name: r.name as string,
      type,
      subtype: r.subtype as string,
      cashFlowCategory: r.cash_flow_category as string,
      description: (r.description as string | null) ?? null,
      isSystem: Boolean(r.is_system),
      isActive: Boolean(r.is_active),
      balance: Math.round(balance * 100) / 100,
      lines: n(r.lines),
    };
  });
}

/** Active accounts for pickers, "1200 Inventory" style. */
export async function accountOptions(filter?: { types?: string[]; subtypes?: string[] }) {
  const conds: SQL[] = [sql`is_active`];
  if (filter?.types?.length) conds.push(sql`type IN (${sql.join(filter.types.map((t) => sql`${t}`), sql`, `)})`);
  if (filter?.subtypes?.length) conds.push(sql`subtype IN (${sql.join(filter.subtypes.map((t) => sql`${t}`), sql`, `)})`);
  return (await rows(sql`SELECT code, name, type FROM accounts WHERE ${sql.join(conds, sql` AND `)} ORDER BY code`)).map((r) => ({ value: r.code as string, label: `${r.code} ${r.name}`, type: r.type as string }));
}

/* ───────────── Expenses ───────────── */

export type ExpenseFilter = { from?: string; to?: string; category?: string; status?: string; q?: string; page?: number; pageSize?: number };

export async function listExpenses(f: ExpenseFilter) {
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const conds: SQL[] = [sql`TRUE`];
  if (f.from) conds.push(sql`e.expense_date >= ${f.from}`);
  if (f.to) conds.push(sql`e.expense_date <= ${f.to}`);
  if (f.category) conds.push(sql`e.category_id = ${f.category}`);
  if (f.status === "posted" || f.status === "void") conds.push(sql`e.status = ${f.status}`);
  if (f.q?.trim()) {
    const t = likeTerm(f.q.trim());
    conds.push(sql`(e.expense_no ILIKE ${t} OR e.description ILIKE ${t} OR e.payee ILIKE ${t} OR e.reference ILIKE ${t})`);
  }
  const data = await rows(sql`
    SELECT e.*, c.name AS category, a.code AS account_code, c.is_marketing, b.name AS bank, s.name AS supplier, u.name AS user_name,
           (SELECT je.id FROM journal_entries je WHERE je.source_type = 'expense' AND je.source_id = e.id::text AND je.source_event = 'main' LIMIT 1) AS journal_id,
           COUNT(*) OVER() AS total_count,
           SUM(e.total) FILTER (WHERE e.status = 'posted') OVER() AS sum_total
    FROM expenses e
    JOIN expense_categories c ON c.id = e.category_id JOIN accounts a ON a.id = c.account_id
    LEFT JOIN bank_accounts b ON b.id = e.bank_account_id LEFT JOIN suppliers s ON s.id = e.supplier_id LEFT JOIN users u ON u.id = e.created_by
    WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY e.expense_date DESC, e.expense_no DESC
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
  `);
  return {
    page,
    pageSize,
    total: data.length ? n(data[0].total_count) : 0,
    sumTotal: data.length ? n(data[0].sum_total) : 0,
    rows: data.map((r) => ({
      id: r.id as string,
      expenseNo: r.expense_no as string,
      date: r.expense_date as string,
      category: r.category as string,
      accountCode: r.account_code as string,
      isMarketing: Boolean(r.is_marketing),
      payee: (r.payee as string | null) ?? (r.supplier as string | null) ?? null,
      description: r.description as string,
      amount: n(r.amount),
      tax: n(r.tax_amount),
      total: n(r.total),
      paymentMethod: r.payment_method as string,
      bank: (r.bank as string | null) ?? null,
      reference: (r.reference as string | null) ?? null,
      status: r.status as string,
      journalId: (r.journal_id as string | null) ?? null,
      user: (r.user_name as string | null) ?? null,
    })),
  };
}

export async function expenseCategoryOptions() {
  return (
    await rows(sql`SELECT c.id, c.name, a.code, c.is_marketing FROM expense_categories c JOIN accounts a ON a.id = c.account_id WHERE c.is_active ORDER BY c.is_marketing, c.name`)
  ).map((r) => ({ value: r.id as string, label: `${r.name} (${r.code})`, isMarketing: Boolean(r.is_marketing) }));
}

/* ───────────── Bank ───────────── */

export async function listBankAccounts() {
  const data = await rows(sql`
    SELECT b.id, b.name, b.bank_name, b.account_no_masked, b.currency, b.is_active, a.code, a.name AS account_name,
           COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
                     WHERE jl.account_id = b.account_id AND je.status = 'posted'), 0) AS ledger_balance,
           (SELECT s.balance FROM bank_statement_lines s WHERE s.bank_account_id = b.id AND s.balance IS NOT NULL ORDER BY s.txn_date DESC, s.created_at DESC LIMIT 1) AS statement_balance,
           (SELECT MAX(s.txn_date) FROM bank_statement_lines s WHERE s.bank_account_id = b.id) AS last_statement_date,
           (SELECT COUNT(*) FROM bank_statement_lines s WHERE s.bank_account_id = b.id AND s.status = 'unmatched')::int AS unmatched
    FROM bank_accounts b JOIN accounts a ON a.id = b.account_id
    ORDER BY b.is_active DESC, a.code
  `);
  return data.map((r) => ({
    id: r.id as string,
    name: r.name as string,
    bankName: (r.bank_name as string | null) ?? null,
    accountNoMasked: (r.account_no_masked as string | null) ?? null,
    currency: r.currency as string,
    isActive: Boolean(r.is_active),
    code: r.code as string,
    accountName: r.account_name as string,
    ledgerBalance: n(r.ledger_balance),
    statementBalance: r.statement_balance === null ? null : n(r.statement_balance),
    lastStatementDate: (r.last_statement_date as string | null) ?? null,
    unmatched: n(r.unmatched),
  }));
}

export async function bankAccountOptions() {
  return (await rows(sql`SELECT b.id, b.name, a.code FROM bank_accounts b JOIN accounts a ON a.id = b.account_id WHERE b.is_active ORDER BY a.code`)).map((r) => ({
    value: r.id as string,
    label: `${r.name} (${r.code})`,
  }));
}

export async function statementLines(bankAccountId: string, status: "unmatched" | "matched" | "excluded", limit = 200) {
  const data = await rows(sql`
    SELECT s.*, je.id AS journal_id, je.entry_no, je.description AS journal_description, u.name AS matched_by_name
    FROM bank_statement_lines s
    LEFT JOIN journal_lines jl ON jl.id = s.matched_journal_line_id
    LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id
    LEFT JOIN users u ON u.id = s.matched_by
    WHERE s.bank_account_id = ${bankAccountId} AND s.status = ${status}
    ORDER BY s.txn_date ${status === "unmatched" ? sql`ASC` : sql`DESC`}, s.created_at
    LIMIT ${limit}
  `);
  return data.map((r) => ({
    id: r.id as string,
    date: r.txn_date as string,
    description: r.description as string,
    reference: (r.reference as string | null) ?? null,
    amount: n(r.amount),
    balance: r.balance === null ? null : n(r.balance),
    journalId: (r.journal_id as string | null) ?? null,
    entryNo: (r.entry_no as string | null) ?? null,
    journalDescription: (r.journal_description as string | null) ?? null,
    matchedBy: (r.matched_by_name as string | null) ?? null,
    matchedAt: r.matched_at ? new Date(r.matched_at as string) : null,
  }));
}

/** Ledger lines on the bank account with no statement line yet (cheques not cleared, payouts in transit). */
export async function unreconciledLedgerLines(bankAccountId: string, limit = 100) {
  const data = await rows(sql`
    SELECT jl.id, je.id AS journal_id, je.entry_no, je.entry_date, je.description, jl.debit - jl.credit AS amount
    FROM bank_accounts b
    JOIN journal_lines jl ON jl.account_id = b.account_id
    JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
    WHERE b.id = ${bankAccountId}
      AND je.reversal_of_id IS NULL AND NOT EXISTS (SELECT 1 FROM journal_entries rv WHERE rv.reversal_of_id = je.id)
      AND NOT EXISTS (SELECT 1 FROM bank_statement_lines s WHERE s.matched_journal_line_id = jl.id)
    ORDER BY je.entry_date DESC
    LIMIT ${limit}
  `);
  return data.map((r) => ({ id: r.id as string, journalId: r.journal_id as string, entryNo: r.entry_no as string, date: r.entry_date as string, description: r.description as string, amount: n(r.amount) }));
}

/* ───────────── e-Invoice ───────────── */

export async function listEinvoices(limit = 100) {
  const data = await rows(sql`
    SELECT d.id, d.document_type, d.source_type, d.source_id, d.period_start, d.period_end, d.status, d.error, d.created_at,
           d.payload -> 'totals' AS totals, jsonb_array_length(COALESCE(d.payload -> 'lines', '[]'::jsonb)) AS line_count,
           (SELECT o.order_number FROM orders o WHERE d.source_type = 'order' AND o.id::text = d.source_id) AS order_number
    FROM einvoice_documents d ORDER BY d.created_at DESC LIMIT ${limit}
  `);
  return data.map((r) => {
    const totals = (r.totals as { totalExcludingTax?: number; totalTax?: number } | null) ?? {};
    return {
      id: r.id as string,
      documentType: r.document_type as string,
      sourceType: r.source_type as string,
      sourceId: (r.source_id as string | null) ?? null,
      orderNumber: (r.order_number as string | null) ?? null,
      periodStart: (r.period_start as string | null) ?? null,
      periodEnd: (r.period_end as string | null) ?? null,
      status: r.status as string,
      error: (r.error as string | null) ?? null,
      createdAt: new Date(r.created_at as string),
      lines: n(r.line_count),
      totalExcludingTax: n(totals.totalExcludingTax),
      totalTax: n(totals.totalTax),
    };
  });
}
