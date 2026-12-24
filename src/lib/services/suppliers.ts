import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { db, schema, type Tx } from "@/lib/db";
import { DomainError } from "@/lib/errors";
import { optText, reqText } from "@/lib/form-schemas";
import { profileSchema } from "@/lib/einvoice/parties";
import { sealProfile } from "@/lib/einvoice/profile-store";
import { nextNumber } from "@/lib/sequences";

/** Classifications of a self-billed e-Invoice; null when the supplier issues its own e-Invoice. */
export const SELF_BILLED_CLASSIFICATIONS = ["034", "035", "036", "037", "045"] as const;

export class SupplierError extends DomainError {}

const supplierCode = z
  .string()
  .trim()
  .min(2)
  .max(20)
  .regex(/^[A-Z0-9_-]+$/i, "Letters, numbers, - and _ only")
  .transform((v) => v.toUpperCase());

export const SUPPLIER_SCHEMA = z.object({
  code: supplierCode,
  name: reqText(160, 2),
  contactName: optText(120),
  email: z.string().trim().email().max(200).nullish().or(z.literal("").transform(() => null)).transform((v) => v ?? null),
  phone: optText(40),
  address: optText(500),
  country: z.string().trim().length(2).toUpperCase().nullish().or(z.literal("").transform(() => null)).transform((v) => v ?? "MY"),
  currency: z.string().trim().length(3).toUpperCase().default("MYR"),
  paymentTermsDays: z.number().int().min(0).max(365).nullish().transform((v) => v ?? 30),
  defaultLeadTimeDays: z.number().int().min(0).max(365).nullish().transform((v) => v ?? 21),
  taxId: optText(40),
  businessRegNo: optText(40),
  sstNo: optText(40),
  bankName: optText(80),
  bankAccountName: optText(120),
  bankAccountNo: optText(40),
  notes: optText(2000),
  selfBilledClassification: z
    .enum(SELF_BILLED_CLASSIFICATIONS)
    .nullish()
    .or(z.literal("").transform(() => null))
    .transform((v) => v ?? null),
  einvoiceProfile: profileSchema.optional(),
  /** Withholding tax code suggested on this supplier's invoices. */
  withholdingCodeId: z
    .string()
    .uuid()
    .nullish()
    .or(z.literal("").transform(() => null))
    .transform((v) => v ?? null),
});

/** The e-Invoice details are encrypted; the audit trail records that they changed, not what they are. */
function columns(input: z.infer<typeof SUPPLIER_SCHEMA>) {
  const { einvoiceProfile, ...rest } = input;
  return einvoiceProfile ? { ...rest, einvoiceProfile: sealProfile(einvoiceProfile) } : rest;
}
const forAudit = (input: z.infer<typeof SUPPLIER_SCHEMA>) => {
  const { einvoiceProfile, ...rest } = input;
  return einvoiceProfile ? { ...rest, einvoiceProfile: "[encrypted]" } : rest;
};

/** A new supplier's code may be left out: the next free running number, SUP-0001, SUP-0002 and so on, is given. */
export const NEW_SUPPLIER_SCHEMA = SUPPLIER_SCHEMA.extend({
  code: z.preprocess((v) => (typeof v === "string" && v.trim() === "" ? undefined : v), supplierCode.optional()),
});

/**
 * The next running supplier code. Numbers are never reused; a number already taken by a code typed by hand is
 * skipped.
 */
async function nextSupplierCode(tx: Tx) {
  for (let i = 0; i < 1000; i++) {
    const code = await nextNumber(tx, "SUP", { yearly: false, pad: 4 });
    const [taken] = await tx.select({ id: schema.suppliers.id }).from(schema.suppliers).where(eq(schema.suppliers.code, code)).limit(1);
    if (!taken) return code;
  }
  throw new SupplierError("Could not find a free supplier code: enter one by hand");
}

export async function createSupplier(userId: string, raw: unknown) {
  const parsed = NEW_SUPPLIER_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const input = { ...parsed, code: parsed.code ?? (await nextSupplierCode(tx)) };
    const [s] = await tx.insert(schema.suppliers).values(columns(input)).returning({ id: schema.suppliers.id, code: schema.suppliers.code });
    await audit({ userId, action: "supplier.create", entityType: "supplier", entityId: s.id, summary: `${input.code} ${input.name}`, after: forAudit(input) }, tx);
    return s;
  });
}

export async function updateSupplier(userId: string, id: string, raw: unknown) {
  const input = SUPPLIER_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const [before] = await tx.select().from(schema.suppliers).where(eq(schema.suppliers.id, id)).for("update").limit(1);
    if (!before) throw new SupplierError("Supplier not found");
    await tx.update(schema.suppliers).set({ ...columns(input), updatedAt: new Date() }).where(eq(schema.suppliers.id, id));
    const changed = Object.fromEntries(Object.entries(forAudit(input)).filter(([k, v]) => k === "einvoiceProfile" || (before as Record<string, unknown>)[k] !== v));
    await audit({ userId, action: "supplier.update", entityType: "supplier", entityId: id, summary: `${input.code}: ${Object.keys(changed).join(", ") || "no changes"}`, after: changed }, tx);
  });
}

export async function setSupplierActive(userId: string, id: string, active: boolean) {
  return db().transaction(async (tx) => {
    const [s] = await tx.update(schema.suppliers).set({ isActive: active, updatedAt: new Date() }).where(eq(schema.suppliers.id, id)).returning();
    if (!s) throw new SupplierError("Supplier not found");
    await audit({ userId, action: active ? "supplier.activate" : "supplier.deactivate", entityType: "supplier", entityId: id, summary: s.name }, tx);
  });
}
