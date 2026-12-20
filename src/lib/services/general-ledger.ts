/**
 * General ledger: every posted line per account, with the opening balance, a running balance and the closing
 * balance, on the reporting basis used by the trial balance (see analytics/finance.ts):
 *   - income and expense accounts restart at zero on each financial year's first day;
 *   - 3200 Retained Earnings receives each finished year's profit on the next year's first day.
 * When a range crosses a financial year, those two steps appear as lines marked "carried forward", so the
 * running balances agree with the trial balance on every date. They are presentation only: nothing is posted.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { addDays, formatDate, formatPeriod } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";
import { financialYear, isProfitAndLoss, openingBalances, profitSen } from "@/lib/services/analytics/finance";
import { SOURCE_LABEL, sourceHref } from "@/lib/services/accounting-queries";
import { MANAGEMENT_NOTE } from "@/lib/services/statement-docs";

export type GlLine = {
  date: string;
  entryId: string | null;
  entryNo: string | null;
  description: string;
  source: string;
  href: string | null;
  debitSen: number;
  creditSen: number;
  balanceSen: number;
  /** A year-end carry-forward shown for presentation; not a posted entry. */
  carried?: boolean;
};

export type GlAccount = {
  code: string;
  name: string;
  type: string;
  openingSen: number;
  debitSen: number;
  creditSen: number;
  /** Net of the year-end carry-forward lines; closing = opening + debits − credits + carried. */
  carriedSen: number;
  closingSen: number;
  lines: GlLine[];
  /** Lines left out because the account has more than `maxLinesPerAccount`; totals still include them. */
  omitted: number;
};

type RawLine = {
  code: string;
  name: string;
  type: string;
  entry_id: string;
  entry_no: string;
  entry_date: string;
  entry_description: string;
  line_description: string | null;
  source_type: string;
  source_id: string | null;
  order_id: string | null;
  debit: string;
  credit: string;
};

const sen = (v: string | number) => Math.round(Number(v) * 100);

/** First days of financial years that start inside (from, to]. */
async function yearStartsWithin(from: string, to: string) {
  const out: string[] = [];
  let fy = await financialYear(from);
  while (addDays(fy.end, 1) <= to) {
    const next = addDays(fy.end, 1);
    out.push(next);
    fy = await financialYear(next);
  }
  return out;
}

export async function generalLedger(opts: { from: string; to: string; account?: string; maxLinesPerAccount?: number }) {
  const { from, to } = opts;
  const max = opts.maxLinesPerAccount ?? Infinity;
  const accountFilter = opts.account ? sql`AND a.code = ${opts.account}` : sql``;
  const [opening, lineRows, accountRows, yearStarts] = await Promise.all([
    openingBalances(from),
    db().execute(sql`
      SELECT a.code, a.name, a.type, je.id AS entry_id, je.entry_no, je.entry_date::text AS entry_date, je.description AS entry_description,
             jl.description AS line_description, je.source_type, je.source_id, jl.debit::text AS debit, jl.credit::text AS credit,
             CASE je.source_type
               WHEN 'shopify_order' THEN (SELECT o.id FROM orders o WHERE o.shopify_id = je.source_id LIMIT 1)
               WHEN 'shopify_refund' THEN (SELECT r.order_id FROM order_refunds r WHERE r.shopify_id = je.source_id LIMIT 1)
               WHEN 'shopify_transaction' THEN (SELECT t.order_id FROM order_transactions t WHERE t.shopify_id = je.source_id LIMIT 1)
               ELSE NULL END AS order_id
      FROM journal_lines jl
      JOIN journal_entries je ON je.id = jl.journal_entry_id
      JOIN accounts a ON a.id = jl.account_id
      WHERE je.status = 'posted' AND je.entry_date BETWEEN ${from} AND ${to} ${accountFilter}
      ORDER BY a.code, je.entry_date, je.entry_no, jl.debit DESC, jl.id
    `),
    db().execute(sql`SELECT code, name, type FROM accounts a WHERE TRUE ${accountFilter} ORDER BY code`),
    yearStartsWithin(from, to),
  ]);

  // Profit of each financial year that ends inside the range, for the carry-forward lines.
  const carriedProfit = new Map<string, number>();
  for (const start of yearStarts) {
    const prev = await financialYear(addDays(start, -1));
    carriedProfit.set(start, await profitSen({ from: prev.start, to: prev.end }));
  }

  const accounts = new Map<string, GlAccount>();
  const ensure = (code: string, name: string, type: string) => {
    let a = accounts.get(code);
    if (!a) {
      a = { code, name, type, openingSen: 0, debitSen: 0, creditSen: 0, carriedSen: 0, closingSen: 0, lines: [], omitted: 0 };
      accounts.set(code, a);
    }
    return a;
  };
  for (const r of accountRows.rows as { code: string; name: string; type: string }[]) {
    const o = opening.find((b) => b.code === r.code);
    if (o?.netSen || opts.account) ensure(r.code, r.name, r.type).openingSen = o?.netSen ?? 0;
  }

  const byAccount = new Map<string, RawLine[]>();
  for (const r of lineRows.rows as RawLine[]) {
    ensure(r.code, r.name, r.type);
    const list = byAccount.get(r.code) ?? [];
    list.push(r);
    byAccount.set(r.code, list);
  }
  // 3200 receives carried profit even in a year with no postings of its own.
  if (yearStarts.length && (!opts.account || opts.account === ACC.retainedEarnings)) {
    const re = (accountRows.rows as { code: string; name: string; type: string }[]).find((r) => r.code === ACC.retainedEarnings);
    if (re && [...carriedProfit.values()].some((v) => v)) ensure(re.code, re.name, re.type);
  }

  for (const acc of accounts.values()) {
    const raw = byAccount.get(acc.code) ?? [];
    let balance = acc.openingSen;
    const lines: GlLine[] = [];
    let next = 0;
    const pushPosted = (r: RawLine) => {
      const d = sen(r.debit);
      const c = sen(r.credit);
      balance += d - c;
      acc.debitSen += d;
      acc.creditSen += c;
      lines.push({
        date: r.entry_date,
        entryId: r.entry_id,
        entryNo: r.entry_no,
        description: r.line_description && r.line_description !== r.entry_description ? `${r.entry_description} — ${r.line_description}` : r.entry_description,
        source: SOURCE_LABEL[r.source_type] ?? r.source_type,
        href: sourceHref(r.source_type, r.source_id, r.order_id),
        debitSen: d,
        creditSen: c,
        balanceSen: balance,
      });
    };
    for (const start of yearStarts) {
      while (next < raw.length && raw[next].entry_date < start) pushPosted(raw[next++]);
      const yearEnd = addDays(start, -1);
      if (isProfitAndLoss(acc.type) && balance !== 0) {
        const amount = -balance;
        balance = 0;
        acc.carriedSen += amount;
        lines.push({
          date: yearEnd,
          entryId: null,
          entryNo: null,
          description: `Year ended ${formatDate(yearEnd)}: balance carried to retained earnings`,
          source: "Carried forward",
          href: null,
          debitSen: amount > 0 ? amount : 0,
          creditSen: amount < 0 ? -amount : 0,
          balanceSen: 0,
          carried: true,
        });
      }
      const profit = carriedProfit.get(start) ?? 0;
      if (acc.code === ACC.retainedEarnings && profit !== 0) {
        balance -= profit;
        acc.carriedSen -= profit;
        lines.push({
          date: start,
          entryId: null,
          entryNo: null,
          description: `${profit >= 0 ? "Profit" : "Loss"} for the year ended ${formatDate(yearEnd)} brought forward`,
          source: "Carried forward",
          href: null,
          debitSen: profit < 0 ? -profit : 0,
          creditSen: profit > 0 ? profit : 0,
          balanceSen: balance,
          carried: true,
        });
      }
    }
    while (next < raw.length) pushPosted(raw[next++]);
    acc.closingSen = balance;
    if (lines.length > max) {
      acc.omitted = lines.length - max;
      acc.lines = lines.slice(0, max);
    } else acc.lines = lines;
  }

  const list = [...accounts.values()].filter((a) => opts.account || a.openingSen || a.lines.length || a.omitted).sort((a, b) => a.code.localeCompare(b.code));
  return { from, to, yearStarts, accounts: list };
}

/* ───────────── Export ───────────── */

/** Excel holds about a million rows; stop well short so a whole-ledger export stays usable. */
const EXPORT_LINE_LIMIT = 200_000;

export async function generalLedgerDoc(opts: { from: string; to: string; account?: string }): Promise<ReportDoc> {
  const gl = await generalLedger({ ...opts, maxLinesPerAccount: EXPORT_LINE_LIMIT });
  const rows: Record<string, unknown>[] = [];
  const money = (s: number) => s / 100;
  let total = 0;
  for (const a of gl.accounts) {
    rows.push({ kind: "heading", date: null, entry: null, description: `${a.code} ${a.name}`, source: null, debit: null, credit: null, balance: null });
    rows.push({ date: gl.from, entry: null, description: "Opening balance", source: null, debit: null, credit: null, balance: money(a.openingSen) });
    for (const l of a.lines) {
      if (total >= EXPORT_LINE_LIMIT) break;
      total++;
      rows.push({ date: l.date, entry: l.entryNo, description: l.description, source: l.source, debit: l.debitSen ? money(l.debitSen) : null, credit: l.creditSen ? money(l.creditSen) : null, balance: money(l.balanceSen) });
    }
    rows.push({ kind: "total", date: gl.to, entry: null, description: `Closing balance ${a.code}`, source: null, debit: money(a.debitSen), credit: money(a.creditSen), balance: money(a.closingSen) });
  }
  const notes = [
    MANAGEMENT_NOTE,
    "Balances are shown as debit positive and credit negative. Income and expense accounts start each financial year at zero; 3200 Retained Earnings receives each finished year's profit on the next year's first day. Those carry-forward lines are marked \"Carried forward\" and are not posted entries.",
  ];
  if (total >= EXPORT_LINE_LIMIT) notes.push(`The export stops at ${EXPORT_LINE_LIMIT.toLocaleString("en-MY")} lines. Export a shorter period or one account at a time.`);
  const one = opts.account ? gl.accounts[0] : null;
  return {
    title: one ? `General ledger: ${one.code} ${one.name}` : "General ledger",
    meta: [
      { label: "Period", value: formatPeriod({ start: gl.from, end: gl.to }) },
      { label: "Accounts", value: String(gl.accounts.length) },
    ],
    kpis: [],
    sheets: [
      {
        name: "General ledger",
        columns: [
          { key: "date", label: "Date", format: "date", width: 12 },
          { key: "entry", label: "Entry", width: 12 },
          { key: "description", label: "Description", width: 56 },
          { key: "source", label: "Source", width: 20 },
          { key: "debit", label: "Debit", format: "money" },
          { key: "credit", label: "Credit", format: "money" },
          { key: "balance", label: "Balance (Dr + / Cr −)", format: "money" },
        ],
        rows,
        pdfRows: 3000,
      },
    ],
    notes,
  };
}
