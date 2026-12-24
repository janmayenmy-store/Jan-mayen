/**
 * Drafts of expenses, manual journals and staff claims: the form's values saved before they are complete.
 *
 * A draft is only a copy of what was typed. It has no document number and is never in the ledger, reports, approvals
 * or payroll. Posting it goes through the same route, checks and approval limits as a new entry, and the draft is
 * deleted in the same transaction, so it cannot be posted twice.
 *
 * Who sees a draft:
 *   - expense and journal drafts: everyone who may record them (accounting.manage), so a colleague can finish one;
 *   - claim drafts (recorded by HR, or the employee's own in My HR): only the person who saved it.
 */
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type Tx } from "@/lib/db";
import type { DraftKind } from "@/lib/db/schema";
import { DomainError } from "@/lib/errors";

export class DraftError extends DomainError {}

const SHARED: Record<DraftKind, boolean> = { expense: true, journal: true, hr_claim: false, my_claim: false };

/** Form values: plain JSON, at most 64 KB. Validated as the document itself only when posted. */
export const draftData = z
  .record(z.string(), z.unknown())
  .refine((v) => JSON.stringify(v).length <= 64_000, "This draft is too large to save");

type Who = { id: string };

function visible(kind: DraftKind, user: Who) {
  return SHARED[kind] ? eq(schema.drafts.kind, kind) : and(eq(schema.drafts.kind, kind), eq(schema.drafts.createdBy, user.id));
}

export async function saveDraft(user: Who, kind: DraftKind, data: Record<string, unknown>, id?: string) {
  const clean = draftData.parse(data);
  delete clean.draftId;
  if (id) {
    if (!z.string().uuid().safeParse(id).success) throw new DraftError("Draft not found");
    const [row] = await db()
      .update(schema.drafts)
      .set({ data: clean, updatedBy: user.id, updatedAt: new Date() })
      .where(and(eq(schema.drafts.id, id), visible(kind, user)))
      .returning({ id: schema.drafts.id });
    if (!row) throw new DraftError("This draft no longer exists: it may have been posted or deleted");
    return { id: row.id, message: "Draft saved." };
  }
  const [row] = await db().insert(schema.drafts).values({ kind, data: clean, createdBy: user.id, updatedBy: user.id }).returning({ id: schema.drafts.id });
  return { id: row.id, message: "Draft saved. It is not posted until you post it." };
}

export async function getDraft(user: Who, kind: DraftKind, id: string) {
  if (!z.string().uuid().safeParse(id).success) return null;
  const [row] = await db().select().from(schema.drafts).where(and(eq(schema.drafts.id, id), visible(kind, user))).limit(1);
  return row ?? null;
}

export async function deleteDraft(user: Who, kind: DraftKind, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new DraftError("Draft not found");
  const [row] = await db().delete(schema.drafts).where(and(eq(schema.drafts.id, id), visible(kind, user))).returning({ id: schema.drafts.id });
  if (!row) throw new DraftError("This draft no longer exists");
}

/**
 * Removes the draft being posted, inside the posting's transaction. Fails, and so rolls the posting back, when the
 * draft has already gone (posted from another tab, or deleted). Returns who saved it.
 */
export async function consumeDraft(tx: Tx, user: Who, kind: DraftKind, id: string) {
  if (!z.string().uuid().safeParse(id).success) throw new DraftError("Draft not found");
  const [row] = await tx.delete(schema.drafts).where(and(eq(schema.drafts.id, id), visible(kind, user))).returning({ createdBy: schema.drafts.createdBy });
  if (!row) throw new DraftError("This draft has already been posted or deleted. Check the list before entering it again.");
  return row;
}

const str = (v: unknown) => (typeof v === "string" && v.trim() ? v.trim() : null);
const num = (v: unknown) => (v === null || v === undefined || v === "" || !Number.isFinite(Number(v)) ? null : Number(v));

export type DraftRow = {
  id: string;
  date: string | null;
  description: string | null;
  amount: number | null;
  employeeId: string | null;
  savedBy: string | null;
  updatedAt: Date;
};

/** Drafts the user can see, newest first, with what to show in a list. */
export async function listDrafts(user: Who, kind: DraftKind): Promise<DraftRow[]> {
  const rows = await db()
    .select({ d: schema.drafts, savedBy: schema.users.name })
    .from(schema.drafts)
    .leftJoin(schema.users, eq(schema.users.id, schema.drafts.updatedBy))
    .where(visible(kind, user))
    .orderBy(desc(schema.drafts.updatedAt))
    .limit(100);
  return rows.map(({ d, savedBy }) => {
    const v = d.data;
    let amount: number | null;
    if (kind === "journal") {
      const lines = Array.isArray(v.lines) ? (v.lines as Record<string, unknown>[]) : [];
      const debits = lines.reduce((a, l) => a + Math.round((num(l?.debit) ?? 0) * 100), 0);
      amount = debits ? debits / 100 : null;
    } else if (kind === "expense") {
      const a = num(v.amount);
      amount = a === null ? null : Math.round((a + (num(v.taxAmount) ?? 0)) * 100) / 100;
    } else amount = num(v.amount);
    return {
      id: d.id,
      date: str(v.date) ?? str(v.expenseDate),
      description: str(v.description),
      amount,
      employeeId: str(v.employeeId),
      savedBy: savedBy ?? null,
      updatedAt: d.updatedAt,
    };
  });
}
