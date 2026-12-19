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
  equity: StatementLine[];
  /** Accumulated profit of earlier financial years (no year-end closing entries are needed). */
  retainedEarnings: number;
  currentYearProfit: number;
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
  const totalAssets = total(assets, debit);
  const totalLiabilities = total(liabilities, credit);
  const totalEquity = total(equity, credit) + accumulated;
  return {
    asOf,
    assets: lines(assets, debit),
    totalAssets: totalAssets / 100,
    liabilities: lines(liabilities, credit),
    totalLiabilities: totalLiabilities / 100,
    equity: lines(equity, credit),
    retainedEarnings: priorYears / 100,
    currentYearProfit: (accumulated - priorYears) / 100,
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
  const bals = await accountBalances(db(), { from: p.start, to: p.end });
  const opening = await accountBalances(db(), { to: addDays(p.start, -1) });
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

export async function trialBalance(asOf: string, from?: string) {
  const bals = await accountBalances(db(), { to: asOf, from });
  const rows = bals.map((b) => ({ code: b.code, name: b.name, type: b.type, debit: b.netSen > 0 ? b.netSen / 100 : 0, credit: b.netSen < 0 ? -b.netSen / 100 : 0 }));
  const totalDebit = rows.reduce((a, r) => a + Math.round(r.debit * 100), 0) / 100;
  const totalCredit = rows.reduce((a, r) => a + Math.round(r.credit * 100), 0) / 100;
  return { asOf, from: from ?? null, rows, totalDebit, totalCredit, balanced: Math.round(totalDebit * 100) === Math.round(totalCredit * 100) };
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

/** Operating expenses and marketing spend by expense category for a period (posted expenses, total including non-recoverable tax, as posted to the ledger). */
export async function expensesByCategory(p: Period) {
  const r = await db().execute(sql`
    SELECT c.name AS category, c.is_marketing, a.code AS account, COUNT(*)::int AS count, SUM(e.total) AS amount
    FROM expenses e JOIN expense_categories c ON c.id = e.category_id JOIN accounts a ON a.id = c.account_id
    WHERE e.status = 'posted' AND e.expense_date BETWEEN ${p.start} AND ${p.end}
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
