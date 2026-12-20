/**
 * Partners of the LLP and their profit-sharing ratios.
 *
 * Each partner has two equity accounts, created with the partner:
 *   - a capital account (3001, 3002 ...): capital contributed under the LLP agreement;
 *   - a current account (3301, 3302 ...): their share of each year's profit, less what they draw.
 * The year-end close credits each current account with the partner's share of the year's profit (see
 * year-end.ts). Drawings recorded against a partner's current account show per partner in the statement of
 * changes in equity; drawings posted to 3100 are shown for the partnership as a whole.
 *
 * Ratios are stored in basis points (10000 = 100%). They are checked to add up to 100% when a year is closed,
 * not on each edit, so one partner's share can be changed before the other's.
 */
import { asc, eq, inArray, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Tx } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { clearAccountCache } from "./ledger";

export class PartnerError extends DomainError {}

const CAPITAL_RANGE: [number, number] = [3001, 3099];
const CURRENT_RANGE: [number, number] = [3301, 3399];

const isoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use a date");
const optionalDate = z
  .union([isoDate, z.literal(""), z.null()])
  .optional()
  .transform((v) => v || null);

/** Percent with up to two decimals, stored as basis points. */
const sharePct = z.coerce
  .number({ message: "Enter the profit share as a percentage" })
  .min(0, "The share cannot be negative")
  .max(100, "The share cannot exceed 100%")
  .refine((v) => Math.abs(v * 100 - Math.round(v * 100)) < 1e-6, "Use at most two decimals")
  .transform((v) => Math.round(v * 100));

export const partnerInput = z.object({
  name: z.string().trim().min(2, "Enter the partner's name").max(120),
  profitSharePct: sharePct,
  joinedOn: optionalDate,
  note: z.string().trim().max(500).optional().nullable(),
});

export const partnerUpdate = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  profitSharePct: sharePct.optional(),
  joinedOn: optionalDate,
  leftOn: optionalDate,
  isActive: z.boolean().optional(),
  note: z.string().trim().max(500).optional().nullable(),
});

async function nextCode(tx: Tx, [lo, hi]: [number, number]): Promise<string> {
  const r = await tx.execute(sql`SELECT code FROM accounts WHERE code ~ '^[0-9]{4}$' AND code::int BETWEEN ${lo} AND ${hi}`);
  const used = new Set((r.rows as { code: string }[]).map((x) => Number(x.code)));
  for (let n = lo; n <= hi; n++) if (!used.has(n)) return String(n);
  throw new PartnerError(`No free account codes left between ${lo} and ${hi}`);
}

export async function createPartner(userId: string, raw: unknown) {
  const v = partnerInput.parse(raw);
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('partners'))`);
    const capitalCode = await nextCode(tx, CAPITAL_RANGE);
    const currentCode = await nextCode(tx, CURRENT_RANGE);
    const [capital] = await tx
      .insert(schema.accounts)
      .values({
        code: capitalCode,
        name: `Capital: ${v.name}`,
        type: "equity",
        subtype: "capital",
        cashFlowCategory: "financing",
        description: `Capital contributed by ${v.name} under the LLP agreement.`,
        isSystem: true,
      })
      .returning();
    const [current] = await tx
      .insert(schema.accounts)
      .values({
        code: currentCode,
        name: `Current account: ${v.name}`,
        type: "equity",
        subtype: "partner_current",
        cashFlowCategory: "financing",
        description: `${v.name}'s share of profit allocated at each year-end close, less drawings.`,
        isSystem: true,
      })
      .returning();
    const [row] = await tx
      .insert(schema.partners)
      .values({ name: v.name, profitShareBps: v.profitSharePct, capitalAccountId: capital.id, currentAccountId: current.id, joinedOn: v.joinedOn, note: v.note || null, createdBy: userId })
      .returning();
    clearAccountCache();
    await audit(
      { userId, action: "accounting.partner.create", entityType: "partner", entityId: row.id, summary: `${v.name}: ${(v.profitSharePct / 100).toFixed(2)}%, accounts ${capitalCode} and ${currentCode}`, after: row },
      tx,
    );
    return { ...row, capitalCode, currentCode };
  });
}

export async function updatePartner(userId: string, id: string, raw: unknown) {
  const v = partnerUpdate.parse(raw);
  return db().transaction(async (tx) => {
    const [p] = await tx.select().from(schema.partners).where(eq(schema.partners.id, id)).for("update").limit(1);
    if (!p) throw new PartnerError("Partner not found");
    const patch: Partial<typeof schema.partners.$inferInsert> = {};
    if (v.name !== undefined && v.name !== p.name) patch.name = v.name;
    if (v.profitSharePct !== undefined) patch.profitShareBps = v.profitSharePct;
    const given = (k: string) => typeof raw === "object" && raw !== null && k in raw;
    if (given("joinedOn")) patch.joinedOn = v.joinedOn ?? null;
    if (given("leftOn")) patch.leftOn = v.leftOn ?? null;
    if (v.isActive !== undefined) patch.isActive = v.isActive;
    if (v.note !== undefined) patch.note = v.note || null;
    if (!Object.keys(patch).length) return p;
    const [row] = await tx
      .update(schema.partners)
      .set({ ...patch, updatedAt: new Date() })
      .where(eq(schema.partners.id, id))
      .returning();
    if (patch.name) {
      await tx.update(schema.accounts).set({ name: `Capital: ${patch.name}` }).where(eq(schema.accounts.id, p.capitalAccountId));
      await tx.update(schema.accounts).set({ name: `Current account: ${patch.name}` }).where(eq(schema.accounts.id, p.currentAccountId));
      clearAccountCache();
    }
    await audit({ userId, action: "accounting.partner.update", entityType: "partner", entityId: id, summary: row.name, before: p, after: row }, tx);
    return row;
  });
}

export type PartnerRow = Awaited<ReturnType<typeof listPartners>>[number];

/** Partners with their account codes and the balances of both accounts (credit balances as positive). */
export async function listPartners(opts: { activeOnly?: boolean } = {}) {
  const rows = await db().select().from(schema.partners).orderBy(asc(schema.partners.name));
  const list = opts.activeOnly ? rows.filter((r) => r.isActive) : rows;
  const ids = list.flatMap((r) => [r.capitalAccountId, r.currentAccountId]);
  const accounts = ids.length ? await db().select({ id: schema.accounts.id, code: schema.accounts.code }).from(schema.accounts).where(inArray(schema.accounts.id, ids)) : [];
  const codeOf = new Map(accounts.map((a) => [a.id, a.code]));
  const bal = ids.length
    ? await db().execute(sql`
        SELECT jl.account_id AS id, COALESCE(SUM(jl.credit - jl.debit), 0) AS bal
        FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id
        WHERE je.status = 'posted' AND jl.account_id IN (${sql.join(ids.map((i) => sql`${i}`), sql`, `)})
        GROUP BY jl.account_id`)
    : { rows: [] };
  const balOf = new Map((bal.rows as { id: string; bal: string }[]).map((b) => [b.id, Number(b.bal)]));
  return list.map((r) => ({
    ...r,
    capitalCode: codeOf.get(r.capitalAccountId) ?? "",
    currentCode: codeOf.get(r.currentAccountId) ?? "",
    capitalBalance: balOf.get(r.capitalAccountId) ?? 0,
    currentBalance: balOf.get(r.currentAccountId) ?? 0,
  }));
}

/** Sum of active partners' shares in basis points, and whether it is exactly 100%. */
export function shareTotal(partners: { isActive: boolean; profitShareBps: number }[]) {
  const bps = partners.filter((p) => p.isActive).reduce((a, p) => a + p.profitShareBps, 0);
  return { bps, complete: bps === 10000 };
}
