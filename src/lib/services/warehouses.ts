/**
 * Warehouses. ERP warehouses are fully editable; Shopify locations are created and named by the Shopify
 * sync, so only their address and the default flag can be changed here.
 */
import { and, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { DomainError } from "@/lib/errors";
import { optText, reqText } from "@/lib/form-schemas";

export class WarehouseError extends DomainError {}

export const WAREHOUSE_SCHEMA = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(20)
    .regex(/^[A-Z0-9_-]+$/i, "Letters, numbers, - and _ only")
    .transform((v) => v.toUpperCase()),
  name: reqText(120, 2),
  address: optText(500),
  isDefault: z.boolean().default(false),
});

export const WAREHOUSE_UPDATE_SCHEMA = WAREHOUSE_SCHEMA.partial();

export async function createWarehouse(userId: string, raw: unknown, client: { ip?: string | null; userAgent?: string | null } = {}) {
  const input = WAREHOUSE_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    if (input.isDefault) await tx.update(schema.warehouses).set({ isDefault: false }).where(eq(schema.warehouses.isDefault, true));
    const [w] = await tx.insert(schema.warehouses).values({ ...input, type: "erp" }).returning({ id: schema.warehouses.id });
    await audit({ userId, action: "warehouse.create", entityType: "warehouse", entityId: w.id, summary: `${input.code} ${input.name}`, after: input, ...client }, tx);
    return w;
  });
}

export async function updateWarehouse(userId: string, id: string, raw: unknown, client: { ip?: string | null; userAgent?: string | null } = {}) {
  const input = WAREHOUSE_UPDATE_SCHEMA.parse(raw);
  return db().transaction(async (tx) => {
    const [before] = await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, id)).for("update").limit(1);
    if (!before) throw new WarehouseError("Warehouse not found");
    const patch = before.type === "shopify_location" ? { address: input.address, isDefault: input.isDefault } : input;
    const clean = Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined));
    if (clean.isDefault) await tx.update(schema.warehouses).set({ isDefault: false }).where(and(eq(schema.warehouses.isDefault, true), ne(schema.warehouses.id, id)));
    await tx.update(schema.warehouses).set({ ...clean, updatedAt: new Date() }).where(eq(schema.warehouses.id, id));
    await audit({ userId, action: "warehouse.update", entityType: "warehouse", entityId: id, summary: before.name, before, after: clean, ...client }, tx);
  });
}

/** Deactivating hides a warehouse from new documents and from valuation, so it must be empty first. */
export async function setWarehouseActive(userId: string, id: string, active: boolean, client: { ip?: string | null; userAgent?: string | null } = {}) {
  return db().transaction(async (tx) => {
    const [w] = await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, id)).for("update").limit(1);
    if (!w) throw new WarehouseError("Warehouse not found");
    if (!active) {
      if (w.type === "shopify_location") throw new WarehouseError("Shopify locations follow Shopify. Deactivate the location in Shopify admin and run a sync.");
      const [{ units }] = (await tx.execute(sql`SELECT COALESCE(SUM(ABS(on_hand)), 0)::int AS units FROM stock_levels WHERE warehouse_id = ${id}`)).rows as { units: number }[];
      if (Number(units) > 0) throw new WarehouseError(`${w.name} still holds ${units} units. Transfer or adjust them out before deactivating.`);
      const [{ open }] = (
        await tx.execute(sql`SELECT
          (SELECT COUNT(*) FROM stock_transfers WHERE status IN ('draft', 'in_transit') AND (from_warehouse_id = ${id} OR to_warehouse_id = ${id}))
          + (SELECT COUNT(*) FROM stocktakes WHERE status = 'counting' AND warehouse_id = ${id})
          + (SELECT COUNT(*) FROM goods_receipts WHERE status = 'draft' AND warehouse_id = ${id}) AS open`)
      ).rows as { open: number }[];
      if (Number(open) > 0) throw new WarehouseError(`${w.name} has open transfers, stocktakes or draft receipts. Finish or cancel them first.`);
    }
    await tx.update(schema.warehouses).set({ isActive: active, ...(active ? {} : { isDefault: false }), updatedAt: new Date() }).where(eq(schema.warehouses.id, id));
    await audit({ userId, action: active ? "warehouse.activate" : "warehouse.deactivate", entityType: "warehouse", entityId: id, summary: w.name, ...client }, tx);
  });
}
