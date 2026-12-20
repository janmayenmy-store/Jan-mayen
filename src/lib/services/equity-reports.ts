/**
 * Statement of changes in equity and the retained earnings report.
 *
 * Equity is shown in five columns, by account subtype:
 *   capital (3000 and each partner's 300x), partners' current accounts (330x), drawings (3100),
 *   retained earnings (3200 plus the profit of every year not yet allocated) and other equity (3900 opening balance).
 * Amounts are credit-positive: a figure that reduces equity is negative.
 *
 * Movements are classified from the ledger, without anything entered by hand:
 *   - profit for the period: the income and expense accounts;
 *   - profit allocated to partners: the year-end close entries (Dr 3200, Cr current accounts);
 *   - capital introduced / withdrawn: credits / debits to capital accounts;
 *   - drawings: everything posted to drawings accounts, and debits to current accounts;
 *   - other movements: anything else, such as credits to current accounts by journal or postings to 3900.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { addDays, formatDate, formatPeriod, localDate, type Period } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";
import { accountBalances } from "./ledger";
import { YEAR_END_CLOSE, profitSen } from "./analytics/finance";
import { closeHistory, financialYears } from "./year-end";

export const EQUITY_COLUMNS = ["capital", "current", "drawings", "retained", "other"] as const;
export type EquityColumn = (typeof EQUITY_COLUMNS)[number];
export const EQUITY_COLUMN_LABELS: Record<EquityColumn, string> = {
  capital: "Capital",
  current: "Partners' current accounts",
  drawings: "Drawings",
  retained: "Retained earnings",
  other: "Other equity",
};

const columnOf = (subtype: string, code: string): EquityColumn =>
  code === ACC.retainedEarnings || subtype === "retained_earnings"
    ? "retained"
    : subtype === "capital"
      ? "capital"
      : subtype === "partner_current"
        ? "current"
        : subtype === "drawings"
          ? "drawings"
          : "other";

type Amounts = Record<EquityColumn, number>; // sen
const zero = (): Amounts => ({ capital: 0, current: 0, drawings: 0, retained: 0, other: 0 });
const sum = (a: Amounts) => EQUITY_COLUMNS.reduce((t, c) => t + a[c], 0);

export type EquityRow = { key: string; label: string; kind?: "total"; amounts: Amounts; total: number };

type Movement = { code: string; name: string; subtype: string; allocated: number; credits: number; debits: number };

async function equityMovements(p: Period): Promise<Movement[]> {
  const r = await db().execute(sql`
    SELECT a.code, a.name, a.subtype,
      COALESCE(SUM(CASE WHEN je.source_type = ${YEAR_END_CLOSE} THEN jl.credit - jl.debit ELSE 0 END), 0) AS allocated,
      COALESCE(SUM(CASE WHEN je.source_type <> ${YEAR_END_CLOSE} THEN jl.credit ELSE 0 END), 0) AS credits,
      COALESCE(SUM(CASE WHEN je.source_type <> ${YEAR_END_CLOSE} THEN jl.debit ELSE 0 END), 0) AS debits
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.status = 'posted' AND a.type = 'equity' AND je.entry_date BETWEEN ${p.start} AND ${p.end}
    GROUP BY a.code, a.name, a.subtype ORDER BY a.code`);
  const sen = (v: string) => Math.round(Number(v) * 100);
  return (r.rows as Record<string, string>[]).map((x) => ({ code: x.code, name: x.name, subtype: x.subtype, allocated: sen(x.allocated), credits: sen(x.credits), debits: sen(x.debits) }));
}

/** Equity at the end of `lastDay` by column, with the profit not yet allocated counted in retained earnings. */
async function equityAt(lastDay: string): Promise<Amounts> {
  const [bals, profit] = await Promise.all([accountBalances(db(), { to: lastDay }), profitSen({ to: lastDay })]);
  const out = zero();
  for (const b of bals.filter((x) => x.type === "equity")) out[columnOf(b.subtype, b.code)] += -b.netSen;
  out.retained += profit;
  return out;
}

export async function changesInEquity(p: Period) {
  const [opening, closing, profit, moves] = await Promise.all([equityAt(addDays(p.start, -1)), equityAt(p.end), profitSen({ from: p.start, to: p.end }), equityMovements(p)]);
  const rows = {
    profit: zero(),
    introduced: zero(),
    withdrawn: zero(),
    allocated: zero(),
    drawings: zero(),
    other: zero(),
  };
  rows.profit.retained = profit;
  for (const m of moves) {
    const col = columnOf(m.subtype, m.code);
    rows.allocated[col] += m.allocated;
    if (col === "capital") {
      rows.introduced.capital += m.credits;
      rows.withdrawn.capital -= m.debits;
    } else if (col === "current") {
      rows.drawings.current -= m.debits;
      rows.other.current += m.credits;
    } else if (col === "drawings") {
      rows.drawings.drawings += m.credits - m.debits;
    } else {
      rows.other[col] += m.credits - m.debits;
    }
  }
  const mk = (key: string, label: string, a: Amounts, kind?: "total"): EquityRow => ({ key, label, kind, amounts: a, total: sum(a) });
  const out: EquityRow[] = [
    mk("opening", `Balance at ${formatDate(addDays(p.start, -1))}`, opening, "total"),
    mk("profit", "Profit (loss) for the period", rows.profit),
    mk("introduced", "Capital introduced", rows.introduced),
    mk("withdrawn", "Capital withdrawn", rows.withdrawn),
    mk("allocated", "Profit allocated to partners", rows.allocated),
    mk("drawings", "Drawings", rows.drawings),
    mk("other", "Other movements", rows.other),
    mk("closing", `Balance at ${formatDate(p.end)}`, closing, "total"),
  ];
  // Opening plus movements must equal closing in every column; anything else means the ledger is out of balance.
  const check = zero();
  for (const c of EQUITY_COLUMNS) check[c] = opening[c] + out.slice(1, -1).reduce((t, r) => t + r.amounts[c], 0) - closing[c];
  return { period: p, rows: out, reconciles: EQUITY_COLUMNS.every((c) => check[c] === 0), partners: await partnerMovements(p) };
}

export type PartnerEquityRow = {
  partnerId: string;
  name: string;
  profitShareBps: number;
  isActive: boolean;
  capitalCode: string;
  currentCode: string;
  capitalOpening: number;
  capitalMovement: number;
  capitalClosing: number;
  currentOpening: number;
  allocated: number;
  drawings: number;
  currentOther: number;
  currentClosing: number;
};

/** Each partner's capital and current account over the period (sen, credit-positive). */
async function partnerMovements(p: Period): Promise<PartnerEquityRow[]> {
  const r = await db().execute(sql`
    WITH acc AS (
      SELECT pt.id AS partner_id, pt.name, pt.profit_share_bps, pt.is_active, 'capital' AS kind, a.id AS account_id, a.code FROM partners pt JOIN accounts a ON a.id = pt.capital_account_id
      UNION ALL
      SELECT pt.id, pt.name, pt.profit_share_bps, pt.is_active, 'current', a.id, a.code FROM partners pt JOIN accounts a ON a.id = pt.current_account_id
    ),
    mv AS (
      SELECT jl.account_id,
        SUM(CASE WHEN je.entry_date < ${p.start} THEN jl.credit - jl.debit ELSE 0 END) AS opening,
        SUM(CASE WHEN je.entry_date >= ${p.start} AND je.source_type = ${YEAR_END_CLOSE} THEN jl.credit - jl.debit ELSE 0 END) AS allocated,
        SUM(CASE WHEN je.entry_date >= ${p.start} AND je.source_type <> ${YEAR_END_CLOSE} THEN jl.debit ELSE 0 END) AS debits,
        SUM(CASE WHEN je.entry_date >= ${p.start} AND je.source_type <> ${YEAR_END_CLOSE} THEN jl.credit ELSE 0 END) AS credits
      FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE je.status = 'posted' AND je.entry_date <= ${p.end} AND jl.account_id IN (SELECT account_id FROM acc)
      GROUP BY jl.account_id
    )
    SELECT acc.partner_id, acc.name, acc.profit_share_bps, acc.is_active, acc.kind, acc.code,
      COALESCE(mv.opening, 0) AS opening, COALESCE(mv.allocated, 0) AS allocated, COALESCE(mv.debits, 0) AS debits, COALESCE(mv.credits, 0) AS credits
    FROM acc LEFT JOIN mv ON mv.account_id = acc.account_id
    ORDER BY acc.name, acc.kind`);
  const sen = (v: string) => Math.round(Number(v) * 100);
  const byPartner = new Map<string, PartnerEquityRow>();
  for (const x of r.rows as Record<string, string & boolean & number>[]) {
    const row =
      byPartner.get(x.partner_id) ??
      ({
        partnerId: x.partner_id,
        name: x.name,
        profitShareBps: Number(x.profit_share_bps),
        isActive: Boolean(x.is_active),
        capitalCode: "",
        currentCode: "",
        capitalOpening: 0,
        capitalMovement: 0,
        capitalClosing: 0,
        currentOpening: 0,
        allocated: 0,
        drawings: 0,
        currentOther: 0,
        currentClosing: 0,
      } satisfies PartnerEquityRow);
    const opening = sen(x.opening);
    const allocated = sen(x.allocated);
    const debits = sen(x.debits);
    const credits = sen(x.credits);
    if (x.kind === "capital") {
      row.capitalCode = x.code;
      row.capitalOpening = opening;
      row.capitalMovement = allocated + credits - debits;
      row.capitalClosing = opening + row.capitalMovement;
    } else {
      row.currentCode = x.code;
      row.currentOpening = opening;
      row.allocated = allocated;
      row.drawings = -debits;
      row.currentOther = credits;
      row.currentClosing = opening + allocated + credits - debits;
    }
    byPartner.set(x.partner_id, row);
  }
  return [...byPartner.values()];
}

/* ───────────────────────────── Retained earnings ───────────────────────────── */

export type RetainedEarningsYear = {
  year: Period;
  broughtForward: number;
  profit: number;
  adjustments: number;
  allocated: number;
  carriedForward: number;
  status: "closed" | "open" | "current";
  closedAt: Date | null;
  closedBy: string | null;
  entryNo: string | null;
};

/** Retained earnings year by year, oldest first: brought forward, profit, allocation to partners, carried forward (sen). */
export async function retainedEarningsByYear(today?: string): Promise<RetainedEarningsYear[]> {
  const years = (await financialYears()).reverse();
  if (!years.length) return [];
  const [history, moves] = await Promise.all([
    closeHistory(),
    db().execute(sql`
      SELECT to_char(je.entry_date, 'YYYY-MM-DD') AS d,
        COALESCE(SUM(CASE WHEN je.source_type = ${YEAR_END_CLOSE} THEN jl.credit - jl.debit ELSE 0 END), 0) AS allocated,
        COALESCE(SUM(CASE WHEN je.source_type <> ${YEAR_END_CLOSE} THEN jl.credit - jl.debit ELSE 0 END), 0) AS other
      FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
      WHERE je.status = 'posted' AND a.code = ${ACC.retainedEarnings}
      GROUP BY je.entry_date`),
  ]);
  const rows = moves.rows as { d: string; allocated: string; other: string }[];
  const sen = (v: string) => Math.round(Number(v) * 100);
  const within = (y: Period, key: "allocated" | "other") => rows.filter((r) => r.d >= y.start && r.d <= y.end).reduce((t, r) => t + sen(r[key]), 0);
  const before = (d: string) => rows.filter((r) => r.d < d).reduce((t, r) => t + sen(r.allocated) + sen(r.other), 0);
  const now = today ?? localDate();
  let bf = before(years[0].start) + (await profitSen({ to: addDays(years[0].start, -1) }));
  const out: RetainedEarningsYear[] = [];
  for (const y of years) {
    const profit = await profitSen({ from: y.start, to: y.end });
    const allocated = within(y, "allocated");
    const adjustments = within(y, "other");
    const close = history.find((h) => h.yearEnd === y.end && !h.reopenedAt) ?? null;
    const cf = bf + profit + adjustments + allocated;
    out.push({
      year: y,
      broughtForward: bf,
      profit,
      adjustments,
      allocated,
      carriedForward: cf,
      status: close ? "closed" : y.end >= now ? "current" : "open",
      closedAt: close?.closedAt ?? null,
      closedBy: close?.closedBy ?? null,
      entryNo: close?.entryNo ?? null,
    });
    bf = cf;
  }
  return out;
}

/* ───────────────────────────── Exports ───────────────────────────── */

const rm = (sen: number) => Math.round(sen) / 100;
const MANAGEMENT = "Management accounts from the ERP ledger, not statutory financial statements.";

export async function changesInEquityDoc(p: Period): Promise<ReportDoc> {
  const s = await changesInEquity(p);
  const notes = [
    MANAGEMENT,
    "Each year's profit stays in retained earnings until the year is closed, when it is allocated to the partners' current accounts by their profit-sharing ratios.",
    "Drawings posted to 3100 are shown for the partnership as a whole; drawings recorded against a partner's current account are shown per partner.",
    ...(s.reconciles ? [] : ["The movements do not add up to the closing balances: check the trial balance."]),
  ];
  return {
    title: "Statement of changes in equity",
    meta: [{ label: "Period", value: formatPeriod(p) }],
    kpis: [],
    sheets: [
      {
        name: "Changes in equity",
        columns: [
          { key: "label", label: "", width: 34 },
          ...EQUITY_COLUMNS.map((c) => ({ key: c, label: EQUITY_COLUMN_LABELS[c], format: "money" as const })),
          { key: "total", label: "Total", format: "money" as const },
        ],
        rows: s.rows.map((r) => ({ label: r.label, kind: r.kind, ...Object.fromEntries(EQUITY_COLUMNS.map((c) => [c, rm(r.amounts[c])])), total: rm(r.total) })),
      },
      {
        name: "Partners",
        columns: [
          { key: "name", label: "Partner", width: 26 },
          { key: "share", label: "Share %", format: "number" as const },
          { key: "capitalOpening", label: "Capital b/f", format: "money" as const },
          { key: "capitalMovement", label: "Capital movements", format: "money" as const },
          { key: "capitalClosing", label: "Capital c/f", format: "money" as const },
          { key: "currentOpening", label: "Current a/c b/f", format: "money" as const },
          { key: "allocated", label: "Profit allocated", format: "money" as const },
          { key: "drawings", label: "Drawings", format: "money" as const },
          { key: "currentOther", label: "Other credits", format: "money" as const },
          { key: "currentClosing", label: "Current a/c c/f", format: "money" as const },
        ],
        rows: s.partners.map((x) => ({
          name: `${x.name}${x.isActive ? "" : " (inactive)"}`,
          share: x.profitShareBps / 100,
          capitalOpening: rm(x.capitalOpening),
          capitalMovement: rm(x.capitalMovement),
          capitalClosing: rm(x.capitalClosing),
          currentOpening: rm(x.currentOpening),
          allocated: rm(x.allocated),
          drawings: rm(x.drawings),
          currentOther: rm(x.currentOther),
          currentClosing: rm(x.currentClosing),
        })),
        note: s.partners.length ? undefined : "No partners are set up. Add them in Accounting → Partners.",
      },
    ],
    notes,
  };
}

export const RE_STATUS_LABEL = { closed: "Closed", open: "Ended, not closed", current: "Current year" } as const;

export async function retainedEarningsDoc(): Promise<ReportDoc> {
  const rows = await retainedEarningsByYear();
  return {
    title: "Retained earnings by financial year",
    meta: [{ label: "Years", value: String(rows.length) }],
    kpis: [],
    sheets: [
      {
        name: "Retained earnings",
        columns: [
          { key: "year", label: "Financial year", width: 26 },
          { key: "bf", label: "Brought forward", format: "money" },
          { key: "profit", label: "Profit (loss)", format: "money" },
          { key: "adjustments", label: "Adjustments", format: "money" },
          { key: "allocated", label: "Allocated to partners", format: "money" },
          { key: "cf", label: "Carried forward", format: "money" },
          { key: "status", label: "Status", width: 20 },
          { key: "entry", label: "Close entry", width: 12 },
        ],
        rows: rows
          .slice()
          .reverse()
          .map((r) => ({
            year: formatPeriod(r.year),
            bf: rm(r.broughtForward),
            profit: rm(r.profit),
            adjustments: rm(r.adjustments),
            allocated: rm(r.allocated),
            cf: rm(r.carriedForward),
            status: RE_STATUS_LABEL[r.status],
            entry: r.entryNo ?? "",
          })),
      },
    ],
    notes: [MANAGEMENT, "Profit stays in retained earnings until its year is closed and allocated to the partners' current accounts."],
  };
}
