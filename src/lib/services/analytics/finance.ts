/**
 * Financial statements from the management ledger (journal_entries / journal_lines).
 *
 * These are MANAGEMENT ACCOUNTS: produced by the ERP from Shopify, purchasing and expense records
 * for decision-making. They are not statutory financial statements; the official records are the
 * books prepared or reviewed by the company's accountant (see docs/ACCOUNTING.md).
 *
 * Profit definitions (identical to the dashboard):
 *   Net sales = 4000 sales − 4020 discounts − 4010 returns
 *   Gross profit = net sales − cost of sales (5000 COGS, 5010 shrinkage/write-offs)
 *   Operating profit = gross profit + shipping & other income − marketing − operating expenses
 *   Net profit = operating profit − tax expense
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { accountBalances } from "@/lib/services/ledger";
import { addDays, periodBounds, type Period } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { ACC } from "@/lib/db/seed-data";
import { POSTED_CLAIM_ROWS } from "@/lib/services/claim-postings";

const RETAINED_EARNINGS = ACC.retainedEarnings;
/** Journal source of the entry that allocates a closed year's profit to the partners' current accounts. */
export const YEAR_END_CLOSE = "year_end_close";

type Bal = Awaited<ReturnType<typeof accountBalances>>[number];
export type StatementLine = { code: string; name: string; amount: number };

const credit = (b: Bal) => -b.netSen; // income accounts carry credit balances
const debit = (b: Bal) => b.netSen;
const lines = (bals: Bal[], sign: (b: Bal) => number): StatementLine[] =>
  bals.filter((b) => b.netSen !== 0).map((b) => ({ code: b.code, name: b.name, amount: sign(b) / 100 }));
const total = (bals: Bal[], sign: (b: Bal) => number) => bals.reduce((a, b) => a + sign(b), 0);

export type ProfitAndLoss = {
  period: Period;
  sales: StatementLine[];
  netSales: number;
  costOfSales: StatementLine[];
  totalCostOfSales: number;
  grossProfit: number;
  grossMargin: number | null;
  otherIncome: StatementLine[];
  totalOtherIncome: number;
  marketing: StatementLine[];
  totalMarketing: number;
  operatingExpenses: StatementLine[];
  totalOperatingExpenses: number;
  operatingProfit: number;
  tax: StatementLine[];
  totalTax: number;
  netProfit: number;
  netMargin: number | null;
};

export async function profitAndLoss(p: Period): Promise<ProfitAndLoss> {
  const bals = (await accountBalances(db(), { from: p.start, to: p.end })).filter((b) => b.type === "income" || b.type === "expense");
  const sales = bals.filter((b) => b.subtype === "revenue" || b.subtype === "revenue_contra");
  const cos = bals.filter((b) => b.subtype === "cogs");
  const other = bals.filter((b) => b.type === "income" && !["revenue", "revenue_contra"].includes(b.subtype));
  const mkt = bals.filter((b) => b.subtype === "marketing");
  const tax = bals.filter((b) => b.subtype === "tax");
  const opex = bals.filter((b) => b.type === "expense" && !["cogs", "marketing", "tax"].includes(b.subtype));
  const netSales = total(sales, credit);
  const totalCos = total(cos, debit);
  const gp = netSales - totalCos;
  const otherInc = total(other, credit);
  const totalMkt = total(mkt, debit);
  const totalOpex = total(opex, debit);
  const op = gp + otherInc - totalMkt - totalOpex;
  const totalTax = total(tax, debit);
  const np = op - totalTax;
  return {
    period: p,
    sales: lines(sales, credit),
    netSales: netSales / 100,
    costOfSales: lines(cos, debit),
    totalCostOfSales: totalCos / 100,
    grossProfit: gp / 100,
    grossMargin: netSales ? gp / netSales : null,
    otherIncome: lines(other, credit),
    totalOtherIncome: otherInc / 100,
    marketing: lines(mkt, debit),
    totalMarketing: totalMkt / 100,
    operatingExpenses: lines(opex, debit),
    totalOperatingExpenses: totalOpex / 100,
    operatingProfit: op / 100,
    tax: lines(tax, debit),
    totalTax: totalTax / 100,
    netProfit: np / 100,
    netMargin: netSales ? np / netSales : null,
  };
}

/** Start of the financial year that contains `date`. */
export async function financialYearStart(date: string): Promise<string> {
  const { financialYearStartMonth: m } = await getSettings("accounting");
  const [y, mm] = date.split("-").map(Number);
  const year = mm >= m ? y : y - 1;
  return `${year}-${String(m).padStart(2, "0")}-01`;
}

export type BalanceSheet = {
  asOf: string;
  assets: StatementLine[];
  totalAssets: number;
  liabilities: StatementLine[];
  totalLiabilities: number;
  /** Equity accounts except 3200 Retained Earnings, which is presented in the three lines below. */
  equity: StatementLine[];
  /**
   * Retained earnings brought forward: the profit of earlier financial years (no closing entries are needed to
   * carry it), plus what was posted to 3200 before this financial year, such as earlier years' allocations.
   */
  retainedEarnings: number;
  currentYearProfit: number;
  /** Profit of a closed year allocated to the partners' current accounts (negative: it leaves retained earnings). */
  allocatedThisYear: number;
  /** Other postings to 3200 dated in this financial year (prior-year adjustments made by journal). */
  retainedAdjustments: number;
  totalEquity: number;
  /** Assets − (liabilities + equity); zero when the ledger balances. */
  difference: number;
};

export async function balanceSheet(asOf: string): Promise<BalanceSheet> {
  const fyStart = await financialYearStart(asOf);
  const all = await accountBalances(db(), { to: asOf });
  const prior = await accountBalances(db(), { to: addDays(fyStart, -1) });
  const pl = (bals: Bal[]) => -bals.filter((b) => b.type === "income" || b.type === "expense").reduce((a, b) => a + b.netSen, 0);
  const assets = all.filter((b) => b.type === "asset");
  const liabilities = all.filter((b) => b.type === "liability");
  const equity = all.filter((b) => b.type === "equity");
  const accumulated = pl(all);
  const priorYears = pl(prior);
  const reBefore = -(prior.find((b) => b.code === RETAINED_EARNINGS)?.netSen ?? 0);
  const reThisYear = await db().execute(sql`
    SELECT COALESCE(SUM(CASE WHEN je.source_type = ${YEAR_END_CLOSE} THEN jl.credit - jl.debit ELSE 0 END), 0) AS allocated,
           COALESCE(SUM(CASE WHEN je.source_type <> ${YEAR_END_CLOSE} THEN jl.credit - jl.debit ELSE 0 END), 0) AS other
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.status = 'posted' AND a.code = ${RETAINED_EARNINGS} AND je.entry_date BETWEEN ${fyStart} AND ${asOf}`);
  const re = reThisYear.rows[0] as { allocated: string; other: string };
  const totalAssets = total(assets, debit);
  const totalLiabilities = total(liabilities, credit);
  const totalEquity = total(equity, credit) + accumulated;
  return {
    asOf,
    assets: lines(assets, debit),
    totalAssets: totalAssets / 100,
    liabilities: lines(liabilities, credit),
    totalLiabilities: totalLiabilities / 100,
    equity: lines(
      equity.filter((b) => b.code !== RETAINED_EARNINGS),
      credit,
    ),
    retainedEarnings: (priorYears + reBefore) / 100,
    currentYearProfit: (accumulated - priorYears) / 100,
    allocatedThisYear: Math.round(Number(re.allocated) * 100) / 100,
    retainedAdjustments: Math.round(Number(re.other) * 100) / 100,
    totalEquity: totalEquity / 100,
    difference: (totalAssets - totalLiabilities - totalEquity) / 100,
  };
}

export type CashFlow = {
  period: Period;
  netProfit: number;
  operatingAdjustments: StatementLine[];
  operating: number;
  investing: StatementLine[];
  totalInvesting: number;
  financing: StatementLine[];
  totalFinancing: number;
  netChange: number;
  openingCash: number;
  closingCash: number;
};

/**
 * Indirect-method cash flow statement. "Cash" is every account with cash-flow category "cash"
 * (cash on hand and bank). Money held by payment gateways (1020 clearing) is working capital until
 * it is paid out to the bank.
 */
export async function cashFlow(p: Period): Promise<CashFlow> {
  // The year-end close only moves profit between equity accounts; it is not a cash movement.
  const bals = await accountBalances(db(), { from: p.start, to: p.end, excludeSourceTypes: [YEAR_END_CLOSE] });
  const opening = await accountBalances(db(), { to: addDays(p.start, -1), excludeSourceTypes: [YEAR_END_CLOSE] });
  const isCash = (b: Bal) => b.cashFlowCategory === "cash";
  const isPL = (b: Bal) => b.type === "income" || b.type === "expense";
  const netProfit = -bals.filter(isPL).reduce((a, b) => a + b.netSen, 0);
  // Accumulated depreciation is a non-cash add-back, so it belongs with operating adjustments.
  const isDepreciation = (b: Bal) => b.code === "1510";
  const opAdj = bals.filter((b) => !isCash(b) && !isPL(b) && (b.cashFlowCategory === "operating" || isDepreciation(b)));
  const inv = bals.filter((b) => !isCash(b) && !isPL(b) && b.cashFlowCategory === "investing" && !isDepreciation(b));
  const fin = bals.filter((b) => !isCash(b) && !isPL(b) && b.cashFlowCategory === "financing");
  const neg = (b: Bal) => -b.netSen; // an increase in a non-cash asset uses cash
  const operating = netProfit + total(opAdj, neg);
  const totalInv = total(inv, neg);
  const totalFin = total(fin, neg);
  const openingCash = opening.filter(isCash).reduce((a, b) => a + b.netSen, 0);
  const netChange = bals.filter(isCash).reduce((a, b) => a + b.netSen, 0);
  return {
    period: p,
    netProfit: netProfit / 100,
    operatingAdjustments: lines(opAdj, neg),
    operating: operating / 100,
    investing: lines(inv, neg),
    totalInvesting: totalInv / 100,
    financing: lines(fin, neg),
    totalFinancing: totalFin / 100,
    netChange: netChange / 100,
    openingCash: openingCash / 100,
    closingCash: (openingCash + netChange) / 100,
  };
}

/* ─────────────────────────── Reporting basis ───────────────────────────
 * The ledger has no closing entries: income and expense accounts keep accumulating across years. Reports that
 * show balances (trial balance, general ledger) present them the conventional way instead:
 *   - income and expense accounts start each financial year at zero;
 *   - the profit of earlier financial years is carried in 3200 Retained Earnings, on top of what is posted there.
 * The totals still balance, because the carried amount is exactly what the income and expense accounts lose.
 */

export const isProfitAndLoss = (type: string) => type === "income" || type === "expense";

/** First and last day of the financial year that contains `date`. */
export async function financialYear(date: string): Promise<Period> {
  const start = await financialYearStart(date);
  const [y, m] = start.split("-").map(Number);
  const next = `${y + 1}-${String(m).padStart(2, "0")}-01`;
  return { start, end: addDays(next, -1) };
}

/** Net profit (in sen) of everything dated in a range, from the income and expense accounts. */
export async function profitSen(p: { from?: string; to: string }) {
  const bals = await accountBalances(db(), p);
  return -bals.filter((b) => isProfitAndLoss(b.type)).reduce((a, b) => a + b.netSen, 0);
}

export type ReportingBalance = { code: string; name: string; type: string; subtype: string; netSen: number };

/**
 * Balances of everything dated up to `lastDay`, presented on the basis of the financial year starting `fyStart`:
 * income and expense from `fyStart` only, and 3200 including the profit of everything dated before `fyStart`.
 */
async function balancesOnBasis(lastDay: string, fyStart: string): Promise<ReportingBalance[]> {
  const [all, ytd, carried, re] = await Promise.all([
    accountBalances(db(), { to: lastDay }),
    lastDay >= fyStart ? accountBalances(db(), { from: fyStart, to: lastDay }) : Promise.resolve([]),
    profitSen({ to: addDays(fyStart, -1) }),
    db().execute(sql`SELECT name FROM accounts WHERE code = ${RETAINED_EARNINGS}`),
  ]);
  const ytdByCode = new Map(ytd.map((b) => [b.code, b.netSen]));
  const out: ReportingBalance[] = all.map((b) => ({
    code: b.code,
    name: b.name,
    type: b.type,
    subtype: b.subtype,
    netSen: isProfitAndLoss(b.type) ? (ytdByCode.get(b.code) ?? 0) : b.code === RETAINED_EARNINGS ? b.netSen - carried : b.netSen,
  }));
  if (carried && !out.some((b) => b.code === RETAINED_EARNINGS)) {
    const name = (re.rows[0] as { name: string } | undefined)?.name ?? "Retained Earnings";
    out.push({ code: RETAINED_EARNINGS, name, type: "equity", subtype: "retained_earnings", netSen: -carried });
    out.sort((x, y) => x.code.localeCompare(y.code));
  }
  return out;
}

/** Balances at the start of `date` (entries dated before it), on the basis of the financial year containing `date`. */
export async function openingBalances(date: string): Promise<ReportingBalance[]> {
  return balancesOnBasis(addDays(date, -1), await financialYearStart(date));
}

/** Balances at the end of `asOf`, on the basis of the financial year containing `asOf`. */
export async function closingBalances(asOf: string): Promise<ReportingBalance[]> {
  return balancesOnBasis(asOf, await financialYearStart(asOf));
}

/** Trial balance at the end of `asOf` on the reporting basis (see above). */
export async function trialBalance(asOf: string) {
  const bals = await closingBalances(asOf);
  const rows = bals.map((b) => ({ code: b.code, name: b.name, type: b.type, debit: b.netSen > 0 ? b.netSen / 100 : 0, credit: b.netSen < 0 ? -b.netSen / 100 : 0 }));
  const totalDebit = rows.reduce((a, r) => a + Math.round(r.debit * 100), 0) / 100;
  const totalCredit = rows.reduce((a, r) => a + Math.round(r.credit * 100), 0) / 100;
  return { asOf, rows, totalDebit, totalCredit, balanced: Math.round(totalDebit * 100) === Math.round(totalCredit * 100) };
}

export type TrialBalanceRow = { code: string; name: string; type: string; openingSen: number; debitSen: number; creditSen: number; closingSen: number };

/**
 * Trial balance with opening balance, debits and credits in the period, and closing balance per account.
 * The period must sit inside one financial year (income and expense accounts restart at each year's first day);
 * a longer period is cut at the end of the first year and `cutTo` says so.
 */
export async function trialBalanceMovements(p: Period) {
  const fy = await financialYear(p.start);
  const end = p.end > fy.end ? fy.end : p.end;
  const [opening, moves] = await Promise.all([openingBalances(p.start), accountBalances(db(), { from: p.start, to: end })]);
  const byCode = new Map<string, TrialBalanceRow>();
  for (const b of opening) byCode.set(b.code, { code: b.code, name: b.name, type: b.type, openingSen: b.netSen, debitSen: 0, creditSen: 0, closingSen: b.netSen });
  for (const m of moves) {
    const row = byCode.get(m.code) ?? { code: m.code, name: m.name, type: m.type, openingSen: 0, debitSen: 0, creditSen: 0, closingSen: 0 };
    row.debitSen += m.debitSen;
    row.creditSen += m.creditSen;
    row.closingSen = row.openingSen + row.debitSen - row.creditSen;
    byCode.set(m.code, row);
  }
  const rows = [...byCode.values()].filter((r) => r.openingSen || r.debitSen || r.creditSen).sort((a, b) => a.code.localeCompare(b.code));
  const sum = (f: (r: TrialBalanceRow) => number) => rows.reduce((a, r) => a + f(r), 0);
  const totals = {
    openingDebitSen: sum((r) => Math.max(r.openingSen, 0)),
    openingCreditSen: sum((r) => Math.max(-r.openingSen, 0)),
    debitSen: sum((r) => r.debitSen),
    creditSen: sum((r) => r.creditSen),
    closingDebitSen: sum((r) => Math.max(r.closingSen, 0)),
    closingCreditSen: sum((r) => Math.max(-r.closingSen, 0)),
  };
  return {
    period: { start: p.start, end },
    cutTo: end !== p.end ? end : null,
    financialYear: fy,
    rows,
    totals,
    balanced: totals.openingDebitSen === totals.openingCreditSen && totals.debitSen === totals.creditSen && totals.closingDebitSen === totals.closingCreditSen,
  };
}

/**
 * Orders in the period that are counted in sales but have no ledger posting yet (auto-posting off,
 * or posting failed). When this is non-zero, ledger-based profit is incomplete for the period.
 */
export async function ledgerCoverage(p: Period) {
  const { from, to } = periodBounds(p);
  const r = await db().execute(sql`
    SELECT COUNT(*)::int AS unposted
    FROM orders o
    WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded
      AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'shopify_order' AND je.source_id = o.shopify_id AND je.status = 'posted')
  `);
  return { unpostedOrders: Number((r.rows[0] as { unposted: number }).unposted) };
}

/**
 * Spend by expense category for a period: posted expenses (total including non-recoverable tax) and staff claims in
 * the ledger, each dated as posted.
 */
export async function expensesByCategory(p: Period) {
  const r = await db().execute(sql`
    WITH e AS (
      SELECT category_id, total, expense_date FROM expenses WHERE status = 'posted'
      UNION ALL
      SELECT category_id, total, expense_date FROM (${POSTED_CLAIM_ROWS}) claims
    )
    SELECT c.name AS category, c.is_marketing, a.code AS account, COUNT(*)::int AS count, SUM(e.total) AS amount
    FROM e JOIN expense_categories c ON c.id = e.category_id JOIN accounts a ON a.id = c.account_id
    WHERE e.expense_date BETWEEN ${p.start} AND ${p.end}
    GROUP BY c.name, c.is_marketing, a.code
    ORDER BY SUM(e.total) DESC
  `);
  return (r.rows as { category: string; is_marketing: boolean; account: string; count: number; amount: string }[]).map((x) => ({
    category: x.category,
    isMarketing: x.is_marketing,
    account: x.account,
    count: x.count,
    amount: Number(x.amount),
  }));
}
