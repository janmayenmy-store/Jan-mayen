import { eq } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { DomainError } from "@/lib/errors";
import { optText, reqText } from "@/lib/form-schemas";
import { profileSchema } from "@/lib/einvoice/parties";
import { sealProfile } from "@/lib/einvoice/profile-store";

/** Classifications of a self-billed e-Invoice; null when the supplier issues its own e-Invoice. */
export const SELF_BILLED_CLASSIFICATIONS = ["034", "035", "036", "037", "045"] as const;

export class SupplierError extends DomainError {}

export const SUPPLIER_SCHEMA = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Z0-9_-]+$/i, "Letters, numbers, - and _ only")
    .transform((v) => v.toUpperCase()),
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

export async function createSupplier(userId: string, raw: unknown) {
  const input = SUPPLIER_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const [s] = await tx.insert(schema.suppliers).values(columns(input)).returning({ id: schema.suppliers.id });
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
