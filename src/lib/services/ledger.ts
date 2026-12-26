/**
 * Management ledger (double entry).
 *
 *  - postEntry(): one balanced journal entry; idempotent per (source_type, source_id, source_event).
 *  - syncPosting(): keeps the ledger in step with a source document that can change after it was posted
 *    (a Shopify order that is edited, cancelled or re-costed). It compares what is already posted with
 *    what should be posted and books only the difference as a new adjustment entry. Posted lines are
 *    never edited, and differences that would land in a locked period are dated in the first open day.
 *
 * The database itself enforces balance, immutability and the period lock (see drizzle/0001).
 * These are MANAGEMENT accounts: they support decisions and reconciliation, and are not a substitute
 * for the statutory accounts prepared by the company's accountant.
 */
import { DomainError } from "@/lib/errors";
import { and, eq, inArray, like, notInArray, or, sql } from "drizzle-orm";
import { schema, type DbOrTx, type Tx } from "@/lib/db";
import { addDays, localDate } from "@/lib/dates";
import { fromSen, type Sen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";

export class LedgerError extends DomainError {}

export type LedgerLine = {
  account: string; // account code
  debit?: Sen;
  credit?: Sen;
  description?: string;
  customerId?: string | null;
  supplierId?: string | null;
  taxCode?: string | null;
};

export type EntryInput = {
  date: string; // YYYY-MM-DD (business-local)
  description: string;
  sourceType: string;
  sourceId?: string | null;
  sourceEvent?: string;
  lines: LedgerLine[];
  userId?: string | null;
  /** Move the entry to the first open day instead of failing when the date is in a locked period. */
  shiftIfLocked?: boolean;
  reversalOfId?: string | null;
};

const accountCache = new Map<string, string>();

export async function accountId(tx: DbOrTx, code: string): Promise<string> {
  const hit = accountCache.get(code);
  if (hit) return hit;
  const [row] = await tx.select({ id: schema.accounts.id }).from(schema.accounts).where(eq(schema.accounts.code, code)).limit(1);
  if (!row) throw new LedgerError(`Account ${code} does not exist. Run the reference-data seed or add it in Accounting → Chart of accounts.`);
  accountCache.set(code, row.id);
  return row.id;
}

export function clearAccountCache() {
  accountCache.clear();
}

/** Removes zero lines, validates whole-sen non-negative amounts and checks the entry balances. */
export function normaliseLines(lines: LedgerLine[]): LedgerLine[] {
  const out: LedgerLine[] = [];
  for (const l of lines) {
    let d = l.debit ?? 0;
    let c = l.credit ?? 0;
    if (!Number.isInteger(d) || !Number.isInteger(c)) throw new LedgerError("Ledger amounts must be whole sen");
    if (d < 0) [d, c] = [0, c - d];
    if (c < 0) [d, c] = [d - c, 0];
    const net = d - c;
    if (net === 0) continue;
    out.push({ ...l, debit: net > 0 ? net : 0, credit: net < 0 ? -net : 0 });
  }
  const dr = out.reduce((a, l) => a + (l.debit ?? 0), 0);
  const cr = out.reduce((a, l) => a + (l.credit ?? 0), 0);
  if (dr !== cr) throw new LedgerError(`Entry does not balance: debits RM ${fromSen(dr)} vs credits RM ${fromSen(cr)}`);
  return out;
}

/** The codes among `codes` that are fixed-asset accounts (kept in step with the asset register). */
export async function fixedAssetCodes(tx: DbOrTx, codes: string[]): Promise<string[]> {
  if (!codes.length) return [];
  const rows = await tx
    .select({ code: schema.accounts.code })
    .from(schema.accounts)
    .where(and(inArray(schema.accounts.code, [...new Set(codes)]), eq(schema.accounts.subtype, "fixed_asset")));
  return rows.map((r) => r.code);
}

export const FIXED_ASSET_ACCOUNT_MESSAGE = (code: string) =>
  `Account ${code} is a fixed-asset account: register assets, run depreciation and record disposals under Accounting → Fixed assets, so the register and the ledger stay equal`;

export async function lockDate(tx: DbOrTx): Promise<string | null> {
  const s = await getSettings("accounting", tx);
  return s.lockDate || null;
}

async function openDate(tx: DbOrTx, date: string, shift: boolean): Promise<string> {
  const lock = await lockDate(tx);
  if (!lock || date > lock) return date;
  if (!shift) throw new LedgerError(`The accounting period is locked up to ${lock}. Choose a later date, or ask a Finance Manager to reopen the period.`);
  return addDays(lock, 1);
}

export async function postEntry(tx: Tx, input: EntryInput): Promise<{ id: string; entryNo: string; created: boolean } | null> {
  const lines = normaliseLines(input.lines);
  if (lines.length < 2) return null;
  const sourceEvent = input.sourceEvent ?? "main";
  if (input.sourceId) {
    const [existing] = await tx
      .select({ id: schema.journalEntries.id, entryNo: schema.journalEntries.entryNo })
      .from(schema.journalEntries)
      .where(
        and(eq(schema.journalEntries.sourceType, input.sourceType), eq(schema.journalEntries.sourceId, input.sourceId), eq(schema.journalEntries.sourceEvent, sourceEvent)),
      )
      .limit(1);
    if (existing) return { ...existing, created: false };
  }
  const date = await openDate(tx, input.date, input.shiftIfLocked ?? false);
  const entryNo = await nextNumber(tx, "JE", { pad: 6 });
  const [entry] = await tx
    .insert(schema.journalEntries)
    .values({
      entryNo,
      entryDate: date,
      description: date === input.date ? input.description : `${input.description} (originally dated ${input.date}; period locked)`,
      sourceType: input.sourceType,
      sourceId: input.sourceId ?? null,
      sourceEvent,
      createdBy: input.userId ?? null,
      reversalOfId: input.reversalOfId ?? null,
    })
    .returning({ id: schema.journalEntries.id });
  const values = [];
  for (const l of lines) {
    values.push({
      journalEntryId: entry.id,
      accountId: await accountId(tx, l.account),
      debit: fromSen(l.debit ?? 0),
      credit: fromSen(l.credit ?? 0),
      description: l.description,
      customerId: l.customerId ?? null,
      supplierId: l.supplierId ?? null,
      taxCode: l.taxCode ?? null,
    });
  }
  await tx.insert(schema.journalLines).values(values);
  return { id: entry.id, entryNo, created: true };
}

/** Net (debit − credit, in sen) already posted per account for a source document and event family. */
export async function postedNet(tx: DbOrTx, sourceType: string, sourceId: string, eventBase: string) {
  const rows = await tx
    .select({
      code: schema.accounts.code,
      net: sql<string>`SUM(${schema.journalLines.debit} - ${schema.journalLines.credit})`,
      entries: sql<number>`COUNT(DISTINCT ${schema.journalEntries.id})::int`,
    })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.journalEntryId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(
      and(
        eq(schema.journalEntries.sourceType, sourceType),
        eq(schema.journalEntries.sourceId, sourceId),
        eq(schema.journalEntries.status, "posted"),
        or(eq(schema.journalEntries.sourceEvent, eventBase), like(schema.journalEntries.sourceEvent, `${eventBase}:%`)),
      ),
    )
    .groupBy(schema.accounts.code);
  const net = new Map<string, Sen>();
  for (const r of rows) net.set(r.code, Math.round(Number(r.net) * 100));
  const [{ count }] = await tx
    .select({ count: sql<number>`COUNT(*)::int` })
    .from(schema.journalEntries)
    .where(
      and(
        eq(schema.journalEntries.sourceType, sourceType),
        eq(schema.journalEntries.sourceId, sourceId),
        or(eq(schema.journalEntries.sourceEvent, eventBase), like(schema.journalEntries.sourceEvent, `${eventBase}:%`)),
      ),
    );
  return { net, entryCount: Number(count) };
}

export async function syncPosting(
  tx: Tx,
  input: {
    sourceType: string;
    sourceId: string;
    eventBase: string;
    date: string;
    description: string;
    lines: LedgerLine[];
    /** Date for difference entries (defaults to today). */
    adjustmentDate?: string;
    customerId?: string | null;
    supplierId?: string | null;
    userId?: string | null;
  },
): Promise<"unchanged" | "posted" | "adjusted"> {
  const desired = new Map<string, Sen>();
  for (const l of normaliseLines(input.lines)) desired.set(l.account, (desired.get(l.account) ?? 0) + (l.debit ?? 0) - (l.credit ?? 0));
  const { net: posted, entryCount } = await postedNet(tx, input.sourceType, input.sourceId, input.eventBase);

  const codes = new Set([...desired.keys(), ...posted.keys()]);
  const diff: LedgerLine[] = [];
  for (const code of codes) {
    const d = (desired.get(code) ?? 0) - (posted.get(code) ?? 0);
    if (d !== 0) diff.push({ account: code, debit: d > 0 ? d : 0, credit: d < 0 ? -d : 0, customerId: input.customerId, supplierId: input.supplierId });
  }
  if (!diff.length) return "unchanged";

  if (entryCount === 0) {
    await postEntry(tx, {
      date: input.date,
      description: input.description,
      sourceType: input.sourceType,
      sourceId: input.sourceId,
      sourceEvent: input.eventBase,
      lines: input.lines.map((l) => ({ customerId: input.customerId, supplierId: input.supplierId, ...l })),
      userId: input.userId,
      shiftIfLocked: true,
    });
    return "posted";
  }
  const adjDate = input.adjustmentDate && input.adjustmentDate >= input.date ? input.adjustmentDate : localDate();
  await postEntry(tx, {
    date: adjDate,
    description: `Adjustment — ${input.description}`,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    sourceEvent: `${input.eventBase}:adj:${entryCount + 1}`,
    lines: diff,
    userId: input.userId,
    shiftIfLocked: true,
  });
  return "adjusted";
}

/** Reverses a posted entry with an equal and opposite entry (used to void manual journals and documents). */
export async function reverseEntry(tx: Tx, entryId: string, date: string, userId: string | null, reason: string) {
  const [entry] = await tx.select().from(schema.journalEntries).where(eq(schema.journalEntries.id, entryId)).limit(1);
  if (!entry) throw new LedgerError("Journal entry not found");
  const lines = await tx
    .select({ code: schema.accounts.code, debit: schema.journalLines.debit, credit: schema.journalLines.credit, customerId: schema.journalLines.customerId, supplierId: schema.journalLines.supplierId })
    .from(schema.journalLines)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(eq(schema.journalLines.journalEntryId, entryId));
  // A payment voucher whose payment entry is reversed is void: the money is treated as not paid.
  await tx
    .update(schema.paymentVouchers)
    .set({ status: "void", voidedAt: new Date(), voidReason: reason, updatedAt: new Date() })
    .where(and(eq(schema.paymentVouchers.journalEntryId, entryId), eq(schema.paymentVouchers.status, "paid")));
  return postEntry(tx, {
    date,
    description: `Reversal of ${entry.entryNo}: ${reason}`,
    sourceType: entry.sourceType,
    sourceId: entry.sourceId ?? entry.id,
    sourceEvent: `${entry.sourceEvent}:reversal`,
    lines: lines.map((l) => ({
      account: l.code,
      debit: Math.round(Number(l.credit) * 100),
      credit: Math.round(Number(l.debit) * 100),
      customerId: l.customerId,
      supplierId: l.supplierId,
    })),
    userId,
    shiftIfLocked: true,
    reversalOfId: entry.id,
  });
}

/** Account balances (debit − credit) up to and including a date, optionally from a start date. */
export async function accountBalances(tx: DbOrTx, opts: { to: string; from?: string; codes?: string[]; excludeSourceTypes?: string[] }) {
  const conds = [eq(schema.journalEntries.status, "posted"), sql`${schema.journalEntries.entryDate} <= ${opts.to}`];
  if (opts.from) conds.push(sql`${schema.journalEntries.entryDate} >= ${opts.from}`);
  if (opts.codes?.length) conds.push(inArray(schema.accounts.code, opts.codes));
  if (opts.excludeSourceTypes?.length) conds.push(notInArray(schema.journalEntries.sourceType, opts.excludeSourceTypes));
  const rows = await tx
    .select({
      code: schema.accounts.code,
      name: schema.accounts.name,
      type: schema.accounts.type,
      subtype: schema.accounts.subtype,
      cashFlowCategory: schema.accounts.cashFlowCategory,
      debit: sql<string>`COALESCE(SUM(${schema.journalLines.debit}),0)`,
      credit: sql<string>`COALESCE(SUM(${schema.journalLines.credit}),0)`,
    })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.journalEntryId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(and(...conds))
    .groupBy(schema.accounts.code, schema.accounts.name, schema.accounts.type, schema.accounts.subtype, schema.accounts.cashFlowCategory)
    .orderBy(schema.accounts.code);
  return rows.map((r) => ({ ...r, debitSen: Math.round(Number(r.debit) * 100), creditSen: Math.round(Number(r.credit) * 100), netSen: Math.round((Number(r.debit) - Number(r.credit)) * 100) }));
}
