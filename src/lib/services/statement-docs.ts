/**
 * Financial statements as report documents, so the page, PDF, Excel and CSV show the same lines.
 *
 * Every statement can carry comparative columns: the profit and loss and cash flow against the previous period,
 * the same period last year or month by month; the balance sheet against the previous month end, the last
 * financial year end or the same date last year. Lines that exist in only one column show zero in the others.
 */
import type { Column, Kpi, ReportDoc, Sheet } from "@/lib/export";
import { addDays, formatDate, formatPeriod, previousPeriod, type Period } from "@/lib/dates";
import { balanceSheet, cashFlow, financialYear, ledgerCoverage, profitAndLoss, trialBalanceMovements } from "@/lib/services/analytics/finance";

export type StatementView = "pl" | "bs" | "cf" | "tb";
export const STATEMENT_TITLES: Record<StatementView, string> = { pl: "Profit and loss", bs: "Balance sheet", cf: "Cash flow statement", tb: "Trial balance" };

export type Compare = "none" | "previous" | "last_year" | "months" | "year_end";
export const COMPARE_OPTIONS: Record<StatementView, { id: Compare; label: string }[]> = {
  pl: [
    { id: "none", label: "No comparison" },
    { id: "previous", label: "Previous period" },
    { id: "last_year", label: "Same period last year" },
    { id: "months", label: "Month by month" },
  ],
  cf: [
    { id: "none", label: "No comparison" },
    { id: "previous", label: "Previous period" },
    { id: "last_year", label: "Same period last year" },
    { id: "months", label: "Month by month" },
  ],
  bs: [
    { id: "none", label: "No comparison" },
    { id: "previous", label: "Previous month end" },
    { id: "year_end", label: "Last financial year end" },
    { id: "last_year", label: "Same date last year" },
  ],
  tb: [{ id: "none", label: "Opening, movement and closing" }],
};
export const parseCompare = (view: StatementView, v: unknown): Compare =>
  COMPARE_OPTIONS[view].some((o) => o.id === v) ? (v as Compare) : "none";

export const MANAGEMENT_NOTE =
  "Management accounts produced by the ERP from Shopify, purchasing, inventory, payroll and expense records. They are not statutory financial statements; the official records are the books prepared or reviewed by the company's accountant.";

/* ───────────── Statement lines ───────────── */

type Line = { section: string; account: string; code?: string; amount: number; kind?: "total"; order?: number };

const SLOTS: Record<"pl" | "bs" | "cf", string[]> = {
  pl: ["Sales", "T:Net sales", "Cost of sales", "T:Gross profit", "Other income", "Marketing", "Operating expenses", "T:Operating profit", "Tax", "T:Net profit"],
  bs: ["Assets", "T:Total assets", "Liabilities", "T:Total liabilities", "Equity", "T:Total equity", "T:Liabilities and equity"],
  cf: [
    "Operating",
    "T:Net cash from operating activities",
    "Investing",
    "T:Net cash from investing activities",
    "Financing",
    "T:Net cash from financing activities",
    "T:Net change in cash",
    "T:Cash at start",
    "T:Cash at end",
  ],
};

const line = (section: string, l: { code: string; name: string; amount: number }, sign = 1): Line => ({ section, account: `${l.code} ${l.name}`, code: l.code, amount: sign * l.amount });
const totalLine = (section: string, amount: number): Line => ({ section, account: "", amount, kind: "total" });

async function plLines(p: Period) {
  const pl = await profitAndLoss(p);
  const lines: Line[] = [
    ...pl.sales.map((l) => line("Sales", l)),
    totalLine("Net sales", pl.netSales),
    ...pl.costOfSales.map((l) => line("Cost of sales", l, -1)),
    totalLine("Gross profit", pl.grossProfit),
    ...pl.otherIncome.map((l) => line("Other income", l)),
    ...pl.marketing.map((l) => line("Marketing", l, -1)),
    ...pl.operatingExpenses.map((l) => line("Operating expenses", l, -1)),
    totalLine("Operating profit", pl.operatingProfit),
    ...pl.tax.map((l) => line("Tax", l, -1)),
    totalLine("Net profit", pl.netProfit),
  ];
  return { lines, pl };
}

async function bsLines(asOf: string) {
  const bs = await balanceSheet(asOf);
  const lines: Line[] = [
    ...bs.assets.map((l) => line("Assets", l)),
    totalLine("Total assets", bs.totalAssets),
    ...bs.liabilities.map((l) => line("Liabilities", l)),
    totalLine("Total liabilities", bs.totalLiabilities),
    ...bs.equity.map((l) => line("Equity", l)),
    { section: "Equity", account: "Retained earnings brought forward", amount: bs.retainedEarnings, order: 1 },
    ...(bs.retainedAdjustments ? [{ section: "Equity", account: "Retained earnings adjustments", amount: bs.retainedAdjustments, order: 2 }] : []),
    { section: "Equity", account: "Profit for the year", amount: bs.currentYearProfit, order: 3 },
    ...(bs.allocatedThisYear ? [{ section: "Equity", account: "Profit allocated to partners", amount: bs.allocatedThisYear, order: 4 }] : []),
    totalLine("Total equity", bs.totalEquity),
    totalLine("Liabilities and equity", Math.round((bs.totalLiabilities + bs.totalEquity) * 100) / 100),
  ];
  return { lines, bs };
}

async function cfLines(p: Period) {
  const cf = await cashFlow(p);
  const lines: Line[] = [
    { section: "Operating", account: "Net profit", amount: cf.netProfit, order: -1 },
    ...cf.operatingAdjustments.map((l) => ({ ...line("Operating", l), account: `Change in ${l.code} ${l.name}` })),
    totalLine("Net cash from operating activities", cf.operating),
    ...cf.investing.map((l) => line("Investing", l)),
    totalLine("Net cash from investing activities", cf.totalInvesting),
    ...cf.financing.map((l) => line("Financing", l)),
    totalLine("Net cash from financing activities", cf.totalFinancing),
    totalLine("Net change in cash", cf.netChange),
    totalLine("Cash at start", cf.openingCash),
    totalLine("Cash at end", cf.closingCash),
  ];
  return { lines, cf };
}

/** One row per line across all columns, in statement order; a line missing from a column is zero there. */
function mergeColumns(view: "pl" | "bs" | "cf", sets: Line[][], keys: string[]) {
  const map = new Map<string, { line: Line; values: Record<string, number> }>();
  sets.forEach((set, i) =>
    set.forEach((l) => {
      const k = l.kind === "total" ? `T|${l.section}` : `${l.section}|${l.code ?? l.account}`;
      const e = map.get(k) ?? { line: l, values: {} };
      e.values[keys[i]] = l.amount;
      map.set(k, e);
    }),
  );
  const slots = SLOTS[view];
  const slotOf = (l: Line) => slots.indexOf(l.kind === "total" ? `T:${l.section}` : l.section);
  return [...map.values()]
    .sort((a, b) => slotOf(a.line) - slotOf(b.line) || (a.line.order ?? 0) - (b.line.order ?? 0) || (a.line.code ?? "~").localeCompare(b.line.code ?? "~"))
    .map(({ line: l, values }) => ({
      section: l.section,
      account: l.account,
      code: l.code ?? null,
      kind: l.kind ?? "line",
      ...Object.fromEntries(keys.map((k) => [k, values[k] ?? 0])),
    }));
}

/* ───────────── Comparative columns ───────────── */

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const lastOfMonth = (date: string) => {
  const [y, m] = date.split("-").map(Number);
  return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
};
/** The same calendar date a year earlier (29 February becomes 28 February). */
export function yearEarlier(date: string) {
  const y = Number(date.slice(0, 4)) - 1;
  const md = date.slice(5) === "02-29" ? "02-28" : date.slice(5);
  return `${y}-${md}`;
}
/** The calendar months a period touches, each cut to the period. */
export function monthsWithin(p: Period): (Period & { label: string })[] {
  const out: (Period & { label: string })[] = [];
  let start = p.start;
  while (start <= p.end) {
    const end = lastOfMonth(start) < p.end ? lastOfMonth(start) : p.end;
    out.push({ start, end, label: `${MONTHS[Number(start.slice(5, 7)) - 1]} ${start.slice(0, 4)}` });
    start = addDays(lastOfMonth(start), 1);
  }
  return out;
}

type ColumnSpec = { key: string; label: string; period: Period };
const MAX_MONTHS = 12;

async function columnSpecs(view: "pl" | "bs" | "cf", p: Period, compare: Compare): Promise<{ specs: ColumnSpec[]; notes: string[] }> {
  const notes: string[] = [];
  if (view === "bs") {
    const asOf = p.end;
    const main: ColumnSpec = { key: "amount", label: formatDate(asOf), period: { start: asOf, end: asOf } };
    let other: string | null = null;
    if (compare === "previous") other = addDays(`${asOf.slice(0, 7)}-01`, -1);
    if (compare === "year_end") other = addDays((await financialYear(asOf)).start, -1);
    if (compare === "last_year") other = yearEarlier(asOf);
    return { specs: other ? [main, { key: "compare", label: formatDate(other), period: { start: other, end: other } }] : [main], notes };
  }
  const main: ColumnSpec = { key: "amount", label: formatPeriod(p), period: p };
  if (compare === "previous") return { specs: [main, { key: "compare", label: formatPeriod(previousPeriod(p)), period: previousPeriod(p) }], notes };
  if (compare === "last_year") {
    const ly = { start: yearEarlier(p.start), end: yearEarlier(p.end) };
    return { specs: [main, { key: "compare", label: formatPeriod(ly), period: ly }], notes };
  }
  if (compare === "months") {
    let months = monthsWithin(p);
    if (months.length > MAX_MONTHS) {
      notes.push(`The period covers ${months.length} months; the month columns show the last ${MAX_MONTHS}. The total column covers the whole period.`);
      months = months.slice(-MAX_MONTHS);
    }
    if (months.length > 1) return { specs: [...months.map((m, i) => ({ key: `m${i + 1}`, label: m.label, period: m })), { ...main, label: "Total" }], notes };
  }
  return { specs: [main], notes };
}

/* ───────────── Documents ───────────── */

const textColumns: Column[] = [
  { key: "section", label: "Section", width: 22 },
  { key: "account", label: "Account", width: 38 },
];

export async function statementDoc(view: StatementView, p: Period, compare: Compare = "none"): Promise<ReportDoc> {
  if (view === "tb") return trialBalanceDoc(p);
  const notes = [MANAGEMENT_NOTE];
  const { specs, notes: specNotes } = await columnSpecs(view, p, compare);
  notes.push(...specNotes);
  const columns: Column[] = [...textColumns, ...specs.map((s) => ({ key: s.key, label: specs.length > 1 ? s.label : "Amount (RM)", format: "money" as const }))];

  if (view !== "bs") {
    for (const s of specs) {
      const coverage = await ledgerCoverage(s.period);
      if (coverage.unpostedOrders)
        notes.push(
          `${coverage.unpostedOrders} order(s) dated ${formatPeriod(s.period)} have no ledger posting yet, so sales and profit there are incomplete. Post them from Accounting → Overview.`,
        );
    }
  }

  if (view === "pl") {
    const built = await Promise.all(specs.map((s) => plLines(s.period)));
    const main = built[specs.findIndex((s) => s.key === "amount")].pl;
    const prev = compare === "previous" || compare === "last_year" ? built[1].pl : null;
    const rows = mergeColumns("pl", built.map((b) => b.lines), specs.map((s) => s.key));
    if (specs.length === 1) {
      for (const r of rows) {
        if (r.section === "Gross profit" && main.grossMargin !== null) r.account = `Margin ${(main.grossMargin * 100).toFixed(1)}%`;
        if (r.section === "Net profit" && main.netMargin !== null) r.account = `Margin ${(main.netMargin * 100).toFixed(1)}%`;
      }
    }
    const kpi = (label: string, value: number, previous?: number): Kpi => ({ label, value, format: "money", ...(prev ? { previous } : {}) });
    return {
      title: "Profit and loss (management)",
      meta: [{ label: "Period", value: formatPeriod(p) }, ...(specs.length > 1 ? [{ label: "Columns", value: specs.map((s) => s.label).join(" · ") }] : [])],
      kpis: [kpi("Net sales", main.netSales, prev?.netSales), kpi("Gross profit", main.grossProfit, prev?.grossProfit), kpi("Net profit", main.netProfit, prev?.netProfit)],
      sheets: [{ name: "Profit and loss", columns, rows }],
      notes: [...notes, "Expenses are shown as negative amounts. Shipping charged to customers is other income; courier costs are in operating expenses."],
    };
  }
  if (view === "bs") {
    const built = await Promise.all(specs.map((s) => bsLines(s.period.end)));
    const rows = mergeColumns("bs", built.map((b) => b.lines), specs.map((s) => s.key));
    built.forEach((b, i) => {
      if (Math.abs(b.bs.difference) >= 0.005) notes.push(`The balance sheet at ${specs[i].label} is out by RM ${b.bs.difference.toFixed(2)}. Check the trial balance.`);
    });
    return {
      title: "Balance sheet (management)",
      meta: [{ label: "As at", value: formatDate(p.end) }, ...(specs.length > 1 ? [{ label: "Compared with", value: specs[1].label }] : [])],
      kpis: [],
      sheets: [{ name: "Balance sheet", columns, rows, pdfRows: 500 }],
      notes,
    };
  }
  const built = await Promise.all(specs.map((s) => cfLines(s.period)));
  const rows = mergeColumns("cf", built.map((b) => b.lines), specs.map((s) => s.key));
  return {
    title: "Cash flow statement (management, indirect method)",
    meta: [{ label: "Period", value: formatPeriod(p) }, ...(specs.length > 1 ? [{ label: "Columns", value: specs.map((s) => s.label).join(" · ") }] : [])],
    kpis: [],
    sheets: [{ name: "Cash flow", columns, rows }],
    notes: [...notes, "Cash is cash on hand and bank accounts. Money held by payment gateways (1020) counts as working capital until it is paid out to the bank."],
  };
}

/** Trial balance with opening balances, the period's debits and credits, and closing balances. */
export async function trialBalanceDoc(p: Period): Promise<ReportDoc> {
  const tb = await trialBalanceMovements(p);
  const notes = [MANAGEMENT_NOTE];
  if (tb.cutTo)
    notes.push(`The dates cross the end of the financial year on ${formatDate(tb.cutTo)}. The trial balance covers one financial year at a time, so it stops there.`);
  notes.push(
    "Income and expense accounts start each financial year at zero. 3200 Retained Earnings includes the profit of earlier financial years, which the ERP carries forward without posting closing entries.",
  );
  if (!tb.balanced) notes.push("Debits and credits do not agree. The database enforces balanced entries, so contact support.");
  const r2 = (s: number) => s / 100;
  const dr = (s: number) => (s > 0 ? s / 100 : null);
  const cr = (s: number) => (s < 0 ? -s / 100 : null);
  const sheet: Sheet = {
    name: "Trial balance",
    columns: [
      { key: "account", label: "Account", width: 40 },
      { key: "openingDebit", label: "Opening Dr", format: "money" },
      { key: "openingCredit", label: "Opening Cr", format: "money" },
      { key: "debit", label: "Debits", format: "money" },
      { key: "credit", label: "Credits", format: "money" },
      { key: "closingDebit", label: "Closing Dr", format: "money" },
      { key: "closingCredit", label: "Closing Cr", format: "money" },
    ],
    rows: [
      ...tb.rows.map((r) => ({
        account: `${r.code} ${r.name}`,
        code: r.code,
        type: r.type,
        openingDebit: dr(r.openingSen),
        openingCredit: cr(r.openingSen),
        debit: r.debitSen ? r2(r.debitSen) : null,
        credit: r.creditSen ? r2(r.creditSen) : null,
        closingDebit: dr(r.closingSen),
        closingCredit: cr(r.closingSen),
      })),
      {
        account: "Total",
        kind: "total",
        openingDebit: r2(tb.totals.openingDebitSen),
        openingCredit: r2(tb.totals.openingCreditSen),
        debit: r2(tb.totals.debitSen),
        credit: r2(tb.totals.creditSen),
        closingDebit: r2(tb.totals.closingDebitSen),
        closingCredit: r2(tb.totals.closingCreditSen),
      },
    ],
    pdfRows: 500,
  };
  return {
    title: "Trial balance",
    meta: [
      { label: "Period", value: formatPeriod(tb.period) },
      { label: "Financial year", value: formatPeriod(tb.financialYear) },
    ],
    kpis: [],
    sheets: [sheet],
    notes,
  };
}
