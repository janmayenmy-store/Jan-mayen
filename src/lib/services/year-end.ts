/**
 * Year-end close for the LLP.
 *
 * Closing a financial year:
 *   1. checks that the year can be closed (see `closeChecks`);
 *   2. allocates the year's net profit (or loss) to the partners' current accounts by their profit-sharing
 *      ratios, in one entry dated the last day of the year: Dr 3200 Retained Earnings, Cr each current account
 *      (the reverse for a loss). Any rounding remainder goes to the partner with the largest share;
 *   3. records the close with the allocation and the lock date it replaced;
 *   4. locks the period up to the year end, so nothing more can be posted into the year.
 * All of it happens in one transaction.
 *
 * The income and expense accounts are not zeroed: reports restart them at each financial year (see
 * analytics/finance.ts), so no closing entries are needed for that.
 *
 * Reopening (Director or Super Administrator, with a reason) moves the lock back to where it was before the
 * close and reverses the allocation, dated the same year end. Only the latest closed year can be reopened. The
 * close record is kept, marked reopened; the database refuses to change or delete it otherwise.
 */
import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema, type DbOrTx, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { addDays, formatDate, localDate, periodBounds, type Period } from "@/lib/dates";
import { fromSen } from "@/lib/money";
import { getSettings, saveSettings, type Settings } from "@/lib/settings";
import { accountBalances, postEntry, reverseEntry } from "./ledger";
import { YEAR_END_CLOSE, isProfitAndLoss } from "./analytics/finance";

export class YearEndError extends DomainError {}

/** The financial year containing `date`, for a year starting on the first of `startMonth`. */
export function fyFor(date: string, startMonth: number): Period {
  const [y, m] = date.split("-").map(Number);
  const year = m >= startMonth ? y : y - 1;
  const start = `${year}-${String(startMonth).padStart(2, "0")}-01`;
  const next = `${year + 1}-${String(startMonth).padStart(2, "0")}-01`;
  return { start, end: addDays(next, -1) };
}

const yearLabel = (y: Period) => `the financial year ended ${formatDate(y.end)}`;
const pct = (bps: number) => `${(bps / 100).toFixed(2).replace(/\.?0+$/, "")}%`;

/* ───────────────────────────── Allocation ───────────────────────────── */

export type AllocationShare = { partnerId: string; name: string; profitShareBps: number; currentCode: string; amountSen: number };

/**
 * Splits `profitSen` by the partners' shares (basis points summing to 10000). Each share is truncated toward
 * zero, so every amount has the sign of the profit, and the remainder (a few sen at most) goes to the partner
 * with the largest share, the earlier name on a tie.
 */
export function allocateProfit(profitSen: number, partners: { id: string; name: string; profitShareBps: number; currentCode: string }[]): AllocationShare[] {
  const out = partners.map((p) => ({ partnerId: p.id, name: p.name, profitShareBps: p.profitShareBps, currentCode: p.currentCode, amountSen: Math.trunc((profitSen * p.profitShareBps) / 10000) }));
  if (!out.length) return out;
  const remainder = profitSen - out.reduce((a, s) => a + s.amountSen, 0);
  const largest = [...out].sort((a, b) => b.profitShareBps - a.profitShareBps || a.name.localeCompare(b.name))[0];
  largest.amountSen += remainder;
  return out;
}

async function activePartners(tx: DbOrTx) {
  const cur = alias(schema.accounts, "cur");
  return tx
    .select({ id: schema.partners.id, name: schema.partners.name, profitShareBps: schema.partners.profitShareBps, currentCode: cur.code })
    .from(schema.partners)
    .innerJoin(cur, eq(cur.id, schema.partners.currentAccountId))
    .where(eq(schema.partners.isActive, true))
    .orderBy(schema.partners.name);
}

async function yearProfitSen(tx: DbOrTx, y: Period) {
  const bals = await accountBalances(tx, { from: y.start, to: y.end });
  return -bals.filter((b) => isProfitAndLoss(b.type)).reduce((a, b) => a + b.netSen, 0);
}

/* ───────────────────────────── Checks ───────────────────────────── */

export type CloseCheck = { key: string; level: "block" | "warn"; ok: boolean; message: string; href?: string };

async function activeCloses(tx: DbOrTx) {
  return tx.select().from(schema.financialYearCloses).where(isNull(schema.financialYearCloses.reopenedAt)).orderBy(desc(schema.financialYearCloses.yearEnd));
}

/** Everything that stops a year being closed ("block") or should be looked at first ("warn"). */
export async function closeChecks(tx: DbOrTx, y: Period, s: Settings<"accounting">, today = localDate()): Promise<CloseCheck[]> {
  const checks: CloseCheck[] = [];
  const closes = await activeCloses(tx);
  const closedEnds = new Set(closes.map((c) => c.yearEnd));

  const ended = y.end < today;
  checks.push({ key: "ended", level: "block", ok: ended, message: ended ? `The year ended on ${formatDate(y.end)}.` : `The year has not ended yet: it ends on ${formatDate(y.end)}.` });

  const already = closedEnds.has(y.end);
  checks.push({ key: "open", level: "block", ok: !already, message: already ? "This year is already closed." : "The year is open." });

  const months = await tx.execute(sql`
    SELECT DISTINCT to_char(je.entry_date, 'YYYY-MM-DD') AS d
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.status = 'posted' AND a.type IN ('income', 'expense') AND je.entry_date < ${y.start}`);
  const earlier = [...new Set((months.rows as { d: string }[]).map((r) => fyFor(r.d, s.financialYearStartMonth).end))].filter((e) => !closedEnds.has(e)).sort();
  checks.push({
    key: "earlier",
    level: "block",
    ok: earlier.length === 0,
    message: earlier.length ? `Close the earlier year${earlier.length > 1 ? "s" : ""} first: ${earlier.map((e) => `ended ${formatDate(e)}`).join(", ")}.` : "Every earlier year with income or expenses is closed.",
  });

  const partners = await activePartners(tx);
  const bps = partners.reduce((a, p) => a + p.profitShareBps, 0);
  checks.push({
    key: "partners",
    level: "block",
    ok: partners.length > 0 && bps === 10000,
    message: !partners.length
      ? "Add the partners and their profit-sharing ratios before closing a year."
      : bps === 10000
        ? `Profit is shared by ${partners.map((p) => `${p.name} ${pct(p.profitShareBps)}`).join(", ")}.`
        : `The active partners' shares add up to ${pct(bps)}, not 100%.`,
    href: "/accounting/year-end/partners",
  });

  const { from, to } = periodBounds(y);
  const unposted = await tx.execute(sql`
    SELECT COUNT(*)::int AS n FROM orders o
    WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded
      AND NOT EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'shopify_order' AND je.source_id = o.shopify_id AND je.status = 'posted')`);
  const n = (unposted.rows[0] as { n: number }).n;
  checks.push({ key: "orders", level: "block", ok: n === 0, message: n ? `${n} Shopify order(s) in the year have no ledger posting, so the profit is incomplete. Post them first.` : "Every Shopify order in the year is posted.", href: "/accounting" });

  const pending = await tx.execute(sql`
    SELECT a.request_no, COALESCE(NULLIF(a.payload->>'date', ''), si.invoice_date::text) AS d
    FROM approval_requests a LEFT JOIN supplier_invoices si ON a.document_type = 'supplier_invoice' AND si.id = a.document_id
    WHERE a.status = 'pending' ORDER BY a.request_no`);
  const rows = pending.rows as { request_no: string; d: string | null }[];
  const inYear = rows.filter((r) => r.d && r.d <= y.end);
  checks.push({
    key: "approvals",
    level: "block",
    ok: inYear.length === 0,
    message: inYear.length ? `Approval requests dated in the year are still pending: ${inYear.map((r) => r.request_no).join(", ")}. Approve or reject them first.` : "No approval requests dated in the year are pending.",
    href: "/accounting/approvals",
  });
  const undated = rows.filter((r) => !r.d);
  if (undated.length) checks.push({ key: "approvals_other", level: "warn", ok: false, message: `${undated.length} void request(s) are pending: ${undated.map((r) => r.request_no).join(", ")}. Check whether they belong to the year.`, href: "/accounting/approvals" });

  const lockOk = !s.lockDate || s.lockDate < y.end;
  checks.push({
    key: "lock",
    level: "block",
    ok: lockOk,
    message: lockOk
      ? s.lockDate
        ? `The period is locked to ${formatDate(s.lockDate)}; closing locks it to ${formatDate(y.end)}.`
        : `Closing locks the period to ${formatDate(y.end)}.`
      : `The period lock (${formatDate(s.lockDate)}) is on or after the year end. Move it back to a date before ${formatDate(y.end)} in Settings → Business rules; closing the year locks it again.`,
    href: "/settings/rules",
  });

  const payroll = await tx.execute(sql`
    SELECT COUNT(*)::int AS n FROM payroll_runs
    WHERE status = 'draft' AND make_date(period_year, period_month, 1) BETWEEN ${y.start}::date AND ${y.end}::date`);
  const drafts = (payroll.rows[0] as { n: number }).n;
  checks.push({ key: "payroll", level: "warn", ok: drafts === 0, message: drafts ? `${drafts} payroll run(s) for months in the year are still drafts, so their cost is not in the ledger.` : "No payroll runs in the year are left in draft.", href: "/hr/payroll" });

  const dep = await tx.execute(sql`
    SELECT to_char(m, 'YYYY-MM-DD') AS m FROM generate_series(${y.start}::date, ${y.end}::date, interval '1 month') AS m
    WHERE EXISTS (
        SELECT 1 FROM fixed_assets fa
        WHERE fa.status <> 'cancelled' AND fa.depreciation_start <= (m + interval '1 month - 1 day')::date
          AND (fa.disposal_date IS NULL OR fa.disposal_date >= m::date)
          AND (fa.opening_through IS NULL OR fa.opening_through < m::date))
      AND NOT EXISTS (SELECT 1 FROM depreciation_runs dr WHERE dr.period = m::date AND dr.status = 'posted')
    ORDER BY m`);
  const missing = (dep.rows as { m: string }[]).map((r) => r.m.slice(0, 7));
  checks.push({
    key: "depreciation",
    level: "warn",
    ok: missing.length === 0,
    message: missing.length ? `Depreciation has not been run for ${missing.join(", ")}.` : "Depreciation is run for every month with assets in use.",
    href: "/accounting/assets",
  });

  const bank = await tx.execute(sql`SELECT COUNT(*)::int AS n FROM bank_statement_lines WHERE status = 'unmatched' AND txn_date BETWEEN ${y.start} AND ${y.end}`);
  const unmatched = (bank.rows[0] as { n: number }).n;
  checks.push({
    key: "bank",
    level: "warn",
    ok: unmatched === 0,
    message: unmatched ? `${unmatched} imported bank statement line(s) in the year are not reconciled.` : "Imported bank statement lines in the year are reconciled.",
    href: "/accounting/bank",
  });

  return checks;
}

/* ───────────────────────────── Status ───────────────────────────── */

export async function financialYearOf(date: string): Promise<Period> {
  const s = await getSettings("accounting");
  return fyFor(date, s.financialYearStartMonth);
}

/** Financial years from the first posted entry to the current one, latest first. */
export async function financialYears(): Promise<Period[]> {
  const s = await getSettings("accounting");
  const r = await db().execute(sql`SELECT to_char(MIN(entry_date), 'YYYY-MM-DD') AS first FROM journal_entries WHERE status = 'posted'`);
  const first = (r.rows[0] as { first: string | null }).first;
  const today = localDate();
  const years: Period[] = [];
  for (let y = fyFor(first && first < today ? first : today, s.financialYearStartMonth); y.start <= today; y = fyFor(addDays(y.end, 1), s.financialYearStartMonth)) years.push(y);
  return years.reverse();
}

export type CloseRecord = Awaited<ReturnType<typeof closeHistory>>[number];

/** Every close, reopened ones included, with who did it and the entry numbers. */
export async function closeHistory() {
  const r = await db().execute(sql`
    SELECT c.*, cu.name AS closed_by_name, ru.name AS reopened_by_name, je.entry_no, rje.entry_no AS reversal_entry_no
    FROM financial_year_closes c
    LEFT JOIN users cu ON cu.id = c.closed_by LEFT JOIN users ru ON ru.id = c.reopened_by
    LEFT JOIN journal_entries je ON je.id = c.journal_entry_id LEFT JOIN journal_entries rje ON rje.id = c.reversal_entry_id
    ORDER BY c.year_end DESC, c.closed_at DESC`);
  return (r.rows as Record<string, unknown>[]).map((x) => ({
    id: x.id as string,
    yearStart: x.year_start as string,
    yearEnd: x.year_end as string,
    profit: Number(x.profit),
    allocations: x.allocations as { partnerId: string; name: string; profitShareBps: number; amount: string }[],
    journalEntryId: (x.journal_entry_id as string | null) ?? null,
    entryNo: (x.entry_no as string | null) ?? null,
    previousLockDate: x.previous_lock_date as string,
    closedBy: (x.closed_by_name as string | null) ?? null,
    closedAt: x.closed_at as Date,
    reopenedBy: (x.reopened_by_name as string | null) ?? null,
    reopenedAt: (x.reopened_at as Date | null) ?? null,
    reopenReason: (x.reopen_reason as string | null) ?? null,
    reversalEntryId: (x.reversal_entry_id as string | null) ?? null,
    reversalEntryNo: (x.reversal_entry_no as string | null) ?? null,
  }));
}

/** What closing the year ending `yearEnd` would do, and whether it can be done now. */
export async function yearEndStatus(yearEnd: string) {
  const s = await getSettings("accounting");
  const year = fyFor(yearEnd, s.financialYearStartMonth);
  if (year.end !== yearEnd) throw new YearEndError(`${formatDate(yearEnd)} is not the last day of a financial year.`);
  const [checks, profit, partners, history] = await Promise.all([closeChecks(db(), year, s), yearProfitSen(db(), year), activePartners(db()), closeHistory()]);
  const bps = partners.reduce((a, p) => a + p.profitShareBps, 0);
  const closes = history.filter((h) => h.yearEnd === yearEnd);
  const active = closes.find((c) => !c.reopenedAt) ?? null;
  const latestActive = history.find((h) => !h.reopenedAt) ?? null;
  return {
    year,
    lockDate: s.lockDate,
    profitSen: profit,
    allocation: bps === 10000 ? allocateProfit(profit, partners) : [],
    checks,
    canClose: checks.every((c) => c.ok || c.level === "warn"),
    close: active,
    /** Only the latest closed year can be reopened. */
    canReopen: !!active && latestActive?.id === active.id,
    history: closes,
  };
}

/* ───────────────────────────── Close and reopen ───────────────────────────── */

export async function closeFinancialYear(userId: string, yearEnd: string, client: { ip?: string | null; userAgent?: string | null } = {}) {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('financial_year_close'))`);
    const s = await getSettings("accounting", tx);
    const year = fyFor(yearEnd, s.financialYearStartMonth);
    if (year.end !== yearEnd) throw new YearEndError(`${formatDate(yearEnd)} is not the last day of a financial year.`);
    const blocking = (await closeChecks(tx, year, s)).filter((c) => c.level === "block" && !c.ok);
    if (blocking.length) throw new YearEndError(blocking.map((c) => c.message).join(" "));

    const profit = await yearProfitSen(tx, year);
    const alloc = allocateProfit(profit, await activePartners(tx));
    const [{ n }] = (await tx.execute(sql`SELECT COUNT(*)::int AS n FROM financial_year_closes WHERE year_end = ${year.end}`)).rows as { n: number }[];

    let entry: { id: string; entryNo: string } | null = null;
    if (profit !== 0) {
      entry = await postEntry(tx, {
        date: year.end,
        description: `Year-end close: ${profit > 0 ? "profit" : "loss"} for ${yearLabel(year)} allocated to the partners`,
        sourceType: YEAR_END_CLOSE,
        sourceId: `FY${year.end}`,
        sourceEvent: `close:${n + 1}`,
        userId,
        lines: [
          profit > 0 ? { account: ACC.retainedEarnings, debit: profit } : { account: ACC.retainedEarnings, credit: -profit },
          ...alloc.map((a) => ({ account: a.currentCode, description: `${a.name}: ${pct(a.profitShareBps)} share`, ...(a.amountSen > 0 ? { credit: a.amountSen } : { debit: -a.amountSen }) })),
        ],
      });
    }
    const [row] = await tx
      .insert(schema.financialYearCloses)
      .values({
        yearStart: year.start,
        yearEnd: year.end,
        profit: fromSen(profit),
        allocations: alloc.map((a) => ({ partnerId: a.partnerId, name: a.name, profitShareBps: a.profitShareBps, amount: fromSen(a.amountSen) })),
        journalEntryId: entry?.id ?? null,
        previousLockDate: s.lockDate,
        closedBy: userId,
      })
      .returning();
    await saveSettings("accounting", { ...s, lockDate: year.end }, userId, tx);

    // Anything committed into the year while this ran would make the allocation wrong.
    if ((await yearProfitSen(tx, year)) !== profit) throw new YearEndError("Entries were posted into the year while it was being closed. Close it again.");

    await audit(
      {
        userId,
        action: "accounting.year_end.close",
        entityType: "financial_year_close",
        entityId: row.id,
        summary: `Closed ${yearLabel(year)}: ${profit >= 0 ? "profit" : "loss"} RM ${fromSen(Math.abs(profit))} allocated${entry ? ` in ${entry.entryNo}` : ""}; period locked to ${year.end}`,
        before: { lockDate: s.lockDate },
        after: { ...row, lockDate: year.end },
        ...client,
      },
      tx,
    );
    return { ...row, entryNo: entry?.entryNo ?? null };
  });
}

export async function reopenFinancialYear(userId: string, closeId: string, reason: string, client: { ip?: string | null; userAgent?: string | null } = {}) {
  const why = reason.trim();
  if (why.length < 5) throw new YearEndError("Give the reason for reopening the year.");
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('financial_year_close'))`);
    const [row] = await tx.select().from(schema.financialYearCloses).where(eq(schema.financialYearCloses.id, closeId)).for("update").limit(1);
    if (!row) throw new YearEndError("Year-end close not found");
    if (row.reopenedAt) throw new YearEndError("This close has already been reopened.");
    const [latest] = await activeCloses(tx);
    if (latest.id !== row.id) throw new YearEndError(`Reopen the year ended ${formatDate(latest.yearEnd)} first; only the latest closed year can be reopened.`);

    const s = await getSettings("accounting", tx);
    const lock = row.previousLockDate && row.previousLockDate < row.yearEnd ? row.previousLockDate : "";
    await saveSettings("accounting", { ...s, lockDate: lock }, userId, tx);
    const reversal = row.journalEntryId ? await reverseEntry(tx, row.journalEntryId, row.yearEnd, userId, `financial year reopened: ${why}`) : null;
    const [updated] = await tx
      .update(schema.financialYearCloses)
      .set({ reopenedBy: userId, reopenedAt: new Date(), reopenReason: why, reversalEntryId: reversal?.id ?? null })
      .where(and(eq(schema.financialYearCloses.id, closeId), isNull(schema.financialYearCloses.reopenedAt)))
      .returning();
    await audit(
      {
        userId,
        action: "accounting.year_end.reopen",
        entityType: "financial_year_close",
        entityId: row.id,
        summary: `Reopened the financial year ended ${formatDate(row.yearEnd)}${reversal ? `; allocation reversed in ${reversal.entryNo}` : ""}; lock moved to ${lock || "none"}. Reason: ${why}`,
        before: { ...row, lockDate: s.lockDate },
        after: { ...updated, lockDate: lock },
        ...client,
      },
      tx,
    );
    return { ...updated, reversalEntryNo: reversal?.entryNo ?? null, lockDate: lock };
  });
}

/**
 * Guards changes to the accounting settings once a year is closed: the lock cannot move before the latest
 * closed year end (reopen the year instead), and the financial year cannot be redefined.
 */
export async function assertAccountingSettingsChange(before: Settings<"accounting">, after: Settings<"accounting">, tx?: Tx) {
  const [latest] = await activeCloses(tx ?? db());
  if (!latest) return;
  if ((after.lockDate || "") < latest.yearEnd) {
    throw new YearEndError(`The financial year ended ${formatDate(latest.yearEnd)} is closed, so the lock date cannot be earlier than ${formatDate(latest.yearEnd)}. Reopen the year from Accounting → Year-end to change it.`);
  }
  if (after.financialYearStartMonth !== before.financialYearStartMonth) {
    throw new YearEndError("The financial year cannot be changed after a year has been closed.");
  }
}
