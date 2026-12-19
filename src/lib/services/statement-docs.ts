/**
 * Financial statements as report documents, so the page, PDF, Excel and CSV show the same lines.
 */
import type { ReportDoc, Sheet } from "@/lib/export";
import { formatDate, formatPeriod, type Period } from "@/lib/dates";
import { balanceSheet, cashFlow, ledgerCoverage, profitAndLoss, trialBalance } from "@/lib/services/analytics/finance";

export type StatementView = "pl" | "bs" | "cf" | "tb";
export const STATEMENT_TITLES: Record<StatementView, string> = { pl: "Profit and loss", bs: "Balance sheet", cf: "Cash flow statement", tb: "Trial balance" };

const MANAGEMENT_NOTE =
  "Management accounts produced by the ERP from Shopify, purchasing, inventory, payroll and expense records. They are not statutory financial statements; the official records are the books prepared or reviewed by the company's accountant.";

type Row = { section: string; account: string; amount: number | null; kind?: "total" | "line" };
const sheet = (name: string, rows: Row[]): Sheet => ({
  name,
  columns: [
    { key: "section", label: "Section", width: 22 },
    { key: "account", label: "Account", width: 38 },
    { key: "amount", label: "Amount (RM)", format: "money" },
  ],
  rows,
});

export async function statementDoc(view: StatementView, p: Period): Promise<ReportDoc> {
  const notes = [MANAGEMENT_NOTE];
  const coverage = view === "bs" || view === "tb" ? null : await ledgerCoverage(p);
  if (coverage?.unpostedOrders) notes.push(`${coverage.unpostedOrders} order(s) in the period have no ledger posting yet, so sales and profit are incomplete. Post them from Accounting → Overview.`);
  if (view === "pl") {
    const pl = await profitAndLoss(p);
    const rows: Row[] = [
      ...pl.sales.map((l) => ({ section: "Sales", account: `${l.code} ${l.name}`, amount: l.amount })),
      { section: "Net sales", account: "", amount: pl.netSales, kind: "total" as const },
      ...pl.costOfSales.map((l) => ({ section: "Cost of sales", account: `${l.code} ${l.name}`, amount: -l.amount })),
      { section: "Gross profit", account: pl.grossMargin === null ? "" : `Margin ${(pl.grossMargin * 100).toFixed(1)}%`, amount: pl.grossProfit, kind: "total" as const },
      ...pl.otherIncome.map((l) => ({ section: "Other income", account: `${l.code} ${l.name}`, amount: l.amount })),
      ...pl.marketing.map((l) => ({ section: "Marketing", account: `${l.code} ${l.name}`, amount: -l.amount })),
      ...pl.operatingExpenses.map((l) => ({ section: "Operating expenses", account: `${l.code} ${l.name}`, amount: -l.amount })),
      { section: "Operating profit", account: "", amount: pl.operatingProfit, kind: "total" as const },
      ...pl.tax.map((l) => ({ section: "Tax", account: `${l.code} ${l.name}`, amount: -l.amount })),
      { section: "Net profit", account: pl.netMargin === null ? "" : `Margin ${(pl.netMargin * 100).toFixed(1)}%`, amount: pl.netProfit, kind: "total" as const },
    ];
    return {
      title: "Profit and loss (management)",
      meta: [{ label: "Period", value: formatPeriod(p) }],
      kpis: [
        { label: "Net sales", value: pl.netSales, format: "money" },
        { label: "Gross profit", value: pl.grossProfit, format: "money" },
        { label: "Net profit", value: pl.netProfit, format: "money" },
      ],
      sheets: [sheet("Profit and loss", rows)],
      notes: [...notes, "Expenses are shown as negative amounts. Shipping charged to customers is other income; courier costs are in operating expenses."],
    };
  }
  if (view === "bs") {
    const bs = await balanceSheet(p.end);
    const rows: Row[] = [
      ...bs.assets.map((l) => ({ section: "Assets", account: `${l.code} ${l.name}`, amount: l.amount })),
      { section: "Total assets", account: "", amount: bs.totalAssets, kind: "total" as const },
      ...bs.liabilities.map((l) => ({ section: "Liabilities", account: `${l.code} ${l.name}`, amount: l.amount })),
      { section: "Total liabilities", account: "", amount: bs.totalLiabilities, kind: "total" as const },
      ...bs.equity.map((l) => ({ section: "Equity", account: `${l.code} ${l.name}`, amount: l.amount })),
      { section: "Equity", account: "Profit of earlier financial years", amount: bs.retainedEarnings },
      { section: "Equity", account: "Profit this financial year", amount: bs.currentYearProfit },
      { section: "Total equity", account: "", amount: bs.totalEquity, kind: "total" as const },
      { section: "Liabilities and equity", account: "", amount: Math.round((bs.totalLiabilities + bs.totalEquity) * 100) / 100, kind: "total" as const },
    ];
    if (Math.abs(bs.difference) >= 0.005) notes.push(`The balance sheet is out by RM ${bs.difference.toFixed(2)}. Check the trial balance.`);
    return { title: "Balance sheet (management)", meta: [{ label: "As at", value: formatDate(p.end) }], kpis: [], sheets: [sheet("Balance sheet", rows)], notes };
  }
  if (view === "cf") {
    const cf = await cashFlow(p);
    const rows: Row[] = [
      { section: "Operating", account: "Net profit", amount: cf.netProfit },
      ...cf.operatingAdjustments.map((l) => ({ section: "Operating", account: `Change in ${l.code} ${l.name}`, amount: l.amount })),
      { section: "Net cash from operating activities", account: "", amount: cf.operating, kind: "total" as const },
      ...cf.investing.map((l) => ({ section: "Investing", account: `${l.code} ${l.name}`, amount: l.amount })),
      { section: "Net cash from investing activities", account: "", amount: cf.totalInvesting, kind: "total" as const },
      ...cf.financing.map((l) => ({ section: "Financing", account: `${l.code} ${l.name}`, amount: l.amount })),
      { section: "Net cash from financing activities", account: "", amount: cf.totalFinancing, kind: "total" as const },
      { section: "Net change in cash", account: "", amount: cf.netChange, kind: "total" as const },
      { section: "Cash at start", account: "", amount: cf.openingCash, kind: "total" as const },
      { section: "Cash at end", account: "", amount: cf.closingCash, kind: "total" as const },
    ];
    return {
      title: "Cash flow statement (management, indirect method)",
      meta: [{ label: "Period", value: formatPeriod(p) }],
      kpis: [],
      sheets: [sheet("Cash flow", rows)],
      notes: [...notes, "Cash is cash on hand and bank accounts. Money held by payment gateways (1020) counts as working capital until it is paid out to the bank."],
    };
  }
  const tb = await trialBalance(p.end);
  if (!tb.balanced) notes.push("Debits and credits do not agree. The database enforces balanced entries, so contact support.");
  return {
    title: "Trial balance",
    meta: [{ label: "As at", value: formatDate(p.end) }],
    kpis: [],
    sheets: [
      {
        name: "Trial balance",
        columns: [
          { key: "code", label: "Code", width: 8 },
          { key: "name", label: "Account", width: 36 },
          { key: "type", label: "Type", width: 10 },
          { key: "debit", label: "Debit (RM)", format: "money" },
          { key: "credit", label: "Credit (RM)", format: "money" },
        ],
        rows: [...tb.rows.filter((r) => r.debit || r.credit), { code: "", name: "Total", type: "", debit: tb.totalDebit, credit: tb.totalCredit }],
      },
    ],
    notes,
  };
}
