/**
 * Inventory core. Every change to stock goes through recordMovement(), which
 *  - writes an immutable stock_movements row (who, when, why, reference),
 *  - updates the per-warehouse stock_levels row,
 *  - maintains FIFO cost layers (for stock ageing) — valuation uses weighted-average cost,
 *  - is idempotent when given an idempotency key (re-processing a webhook never double-counts).
 *
 * Warehouse types
 *  - shopify_location: on-hand mirrors Shopify. The ERP records sales at fulfilment, returns on restock
 *    and any remaining difference as a "shopify_sync" movement, so history adds up to Shopify's figure.
 *  - erp: stock that exists only in the ERP (back room, studio, consignment, …). Cannot go negative.
 */
import { DomainError } from "@/lib/errors";
import { and, asc, eq, gt, sql } from "drizzle-orm";
import { schema, type DbOrTx, type Tx } from "@/lib/db";
import type { MovementType } from "@/lib/db/schema";
import { nextNumber } from "@/lib/sequences";
import { localDate } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { postShopifyStockDay } from "./stock-posting";

export class InventoryError extends DomainError {}

export type MovementInput = {
  variantId: string;
  warehouseId: string;
  type: MovementType;
  /** Signed change in on-hand units. */
  quantity: number;
  damagedDelta?: number;
  unitCost?: number | null;
  date?: Date;
  referenceType?: string;
  referenceId?: string;
  referenceNo?: string;
  note?: string;
  source?: "erp" | "shopify" | "system";
  idempotencyKey?: string;
  userId?: string | null;
  allowNegative?: boolean;
  /** Set when the movement will be pushed to Shopify after commit. */
  pushPending?: boolean;
};

export type MovementResult = { id: number; movementNo: string; onHandAfter: number } | null;

async function lockLevel(tx: DbOrTx, variantId: string, warehouseId: string) {
  await tx
    .insert(schema.stockLevels)
    .values({ variantId, warehouseId })
    .onConflictDoNothing({ target: [schema.stockLevels.variantId, schema.stockLevels.warehouseId] });
  const res = await tx.execute<{
    on_hand: number;
    available: number;
    committed: number;
    reserved: number;
    damaged: number;
  }>(sql`SELECT on_hand, available, committed, reserved, damaged FROM stock_levels WHERE variant_id = ${variantId} AND warehouse_id = ${warehouseId} FOR UPDATE`);
  return res.rows[0];
}

export async function recordMovement(tx: Tx, m: MovementInput): Promise<MovementResult> {
  if (!Number.isInteger(m.quantity) || !Number.isInteger(m.damagedDelta ?? 0)) throw new InventoryError("Quantities must be whole units");
  if (m.quantity === 0 && !(m.damagedDelta ?? 0)) return null;
  if (m.idempotencyKey) {
    const [dup] = await tx
      .select({ id: schema.stockMovements.id })
      .from(schema.stockMovements)
      .where(eq(schema.stockMovements.idempotencyKey, m.idempotencyKey))
      .limit(1);
    if (dup) return null;
  }

  const [wh] = await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, m.warehouseId)).limit(1);
  if (!wh) throw new InventoryError("Warehouse not found");

  const level = await lockLevel(tx, m.variantId, m.warehouseId);
  const onHandAfter = level.on_hand + m.quantity;
  const damagedAfter = level.damaged + (m.damagedDelta ?? 0);
  const allowNegative = m.allowNegative ?? wh.type === "shopify_location";
  if (!allowNegative && onHandAfter < 0) {
    throw new InventoryError(`Insufficient stock in ${wh.name}: on hand ${level.on_hand}, change ${m.quantity}`);
  }
  if (damagedAfter < 0) throw new InventoryError(`Damaged quantity cannot go below zero in ${wh.name}`);
  if (wh.type === "erp" && damagedAfter > Math.max(onHandAfter, 0)) throw new InventoryError("Damaged units cannot exceed units on hand");

  // ERP warehouses derive "available"; Shopify locations keep Shopify's committed/reserved figures.
  const availableAfter =
    wh.type === "erp" ? onHandAfter - damagedAfter - level.reserved - level.committed : level.available + m.quantity - (m.damagedDelta ?? 0);

  await tx
    .update(schema.stockLevels)
    .set({ onHand: onHandAfter, damaged: damagedAfter, available: availableAfter, updatedAt: new Date() })
    .where(and(eq(schema.stockLevels.variantId, m.variantId), eq(schema.stockLevels.warehouseId, m.warehouseId)));

  const movementNo = await nextNumber(tx, "MV", { pad: 6 });
  const [row] = await tx
    .insert(schema.stockMovements)
    .values({
      movementNo,
      movementDate: m.date ?? new Date(),
      variantId: m.variantId,
      warehouseId: m.warehouseId,
      movementType: m.type,
      quantity: m.quantity,
      damagedDelta: m.damagedDelta ?? 0,
      unitCost: m.unitCost == null ? null : m.unitCost.toFixed(4),
      onHandAfter,
      referenceType: m.referenceType,
      referenceId: m.referenceId,
      referenceNo: m.referenceNo,
      note: m.note,
      source: m.source ?? "erp",
      shopifyPushStatus: m.pushPending ? "pending" : "not_applicable", // becomes "pushed" or "failed" after the Shopify call
      idempotencyKey: m.idempotencyKey,
      createdBy: m.userId ?? null,
    })
    .returning({ id: schema.stockMovements.id });
  return { id: row.id, movementNo, onHandAfter };
}

/* ───────────── Cost: weighted average + FIFO layers ───────────── */

export async function totalOnHand(tx: DbOrTx, variantId: string): Promise<number> {
  const res = await tx.execute<{ q: number }>(sql`SELECT COALESCE(SUM(on_hand),0)::int AS q FROM stock_levels WHERE variant_id = ${variantId}`);
  return Number(res.rows[0]?.q ?? 0);
}

/** Current unit cost used for valuation and COGS: ERP average cost, else Shopify's unit cost. */
export async function currentUnitCost(tx: DbOrTx, variantId: string): Promise<{ cost: number | null; source: "erp_avg_cost" | "shopify_unit_cost" | "missing" }> {
  const [v] = await tx
    .select({ avgCost: schema.variants.avgCost, shopifyUnitCost: schema.variants.shopifyUnitCost })
    .from(schema.variants)
    .where(eq(schema.variants.id, variantId))
    .limit(1);
  if (v?.avgCost != null) return { cost: Number(v.avgCost), source: "erp_avg_cost" };
  if (v?.shopifyUnitCost != null) return { cost: Number(v.shopifyUnitCost), source: "shopify_unit_cost" };
  return { cost: null, source: "missing" };
}

/**
 * Sets a variant's weighted-average cost. The change is recorded in variant_cost_history as taking effect at
 * `effectiveAt`, the document's business date, not the moment it is posted, so a receipt posted late values
 * the stock from the date its units arrived (stock valuation reads quantities by movement date too).
 * The setting is local to the transaction and cleared straight after, so later cost changes in the same
 * transaction (a Shopify unit-cost update, say) take their own time.
 */
export async function setVariantAvgCost(tx: Tx, variantId: string, avgCost: number, effectiveAt: Date) {
  await tx.execute(sql`SELECT set_config('jm.cost_effective_at', ${effectiveAt.toISOString()}, true)`);
  await tx.update(schema.variants).set({ avgCost: avgCost.toFixed(4), updatedAt: new Date() }).where(eq(schema.variants.id, variantId));
  await tx.execute(sql`SELECT set_config('jm.cost_effective_at', '', true)`);
}

/**
 * Receipt of stock at a known landed cost: updates the weighted-average cost and adds a FIFO layer.
 * Call BEFORE recordMovement for the receipt so `onHandBefore` excludes the new units.
 */
export async function receiveCost(
  tx: Tx,
  input: { variantId: string; quantity: number; unitCost: number; receivedAt: Date; sourceType: string; sourceId?: string },
) {
  if (input.quantity <= 0) return;
  const onHandBefore = Math.max(0, await totalOnHand(tx, input.variantId));
  const { cost: oldCost } = await currentUnitCost(tx, input.variantId);
  const base = oldCost ?? input.unitCost;
  const newAvg = (onHandBefore * base + input.quantity * input.unitCost) / (onHandBefore + input.quantity);
  await setVariantAvgCost(tx, input.variantId, newAvg, input.receivedAt);
  await tx.insert(schema.costLayers).values({
    variantId: input.variantId,
    receivedAt: input.receivedAt,
    quantityReceived: input.quantity,
    quantityRemaining: input.quantity,
    unitCost: input.unitCost.toFixed(4),
    sourceType: input.sourceType,
    sourceId: input.sourceId,
  });
}

/** Adds a FIFO layer without changing average cost (opening stock, Shopify-side increases, returns). */
export async function addLayer(tx: DbOrTx, input: { variantId: string; quantity: number; unitCost: number | null; receivedAt: Date; sourceType: string; sourceId?: string }) {
  if (input.quantity <= 0) return;
  await tx.insert(schema.costLayers).values({
    variantId: input.variantId,
    receivedAt: input.receivedAt,
    quantityReceived: input.quantity,
    quantityRemaining: input.quantity,
    unitCost: (input.unitCost ?? 0).toFixed(4),
    sourceType: input.sourceType,
    sourceId: input.sourceId,
  });
}

/** Consumes FIFO layers oldest-first (sales, write-offs, negative adjustments). */
export async function consumeLayers(tx: DbOrTx, variantId: string, quantity: number) {
  let remaining = quantity;
  if (remaining <= 0) return;
  const layers = await tx
    .select({ id: schema.costLayers.id, q: schema.costLayers.quantityRemaining })
    .from(schema.costLayers)
    .where(and(eq(schema.costLayers.variantId, variantId), gt(schema.costLayers.quantityRemaining, 0)))
    .orderBy(asc(schema.costLayers.receivedAt), asc(schema.costLayers.id));
  for (const l of layers) {
    if (remaining <= 0) break;
    const take = Math.min(l.q, remaining);
    await tx
      .update(schema.costLayers)
      .set({ quantityRemaining: l.q - take })
      .where(eq(schema.costLayers.id, l.id));
    remaining -= take;
  }
}

/** Keeps FIFO layers in step with a signed on-hand change that has no specific receipt cost. */
export async function syncLayersForDelta(tx: Tx, variantId: string, delta: number, when: Date, sourceType: string, sourceId?: string) {
  if (delta > 0) {
    const { cost } = await currentUnitCost(tx, variantId);
    await addLayer(tx, { variantId, quantity: delta, unitCost: cost, receivedAt: when, sourceType, sourceId });
  } else if (delta < 0) {
    await consumeLayers(tx, variantId, -delta);
  }
}

/* ───────────── Shopify mirror ───────────── */

export type ExpectedChangeInput = {
  variantId: string;
  warehouseId: string;
  /** Signed units Shopify has yet to move: positive for a receipt, negative for a return. */
  quantity: number;
  unitCost: number | null;
  sourceType: "grn" | "purchase_return";
  sourceId: string;
  referenceNo: string;
};

/**
 * Records units a document has already costed and posted at a Shopify location in mirror mode, so the sync
 * can recognise Shopify's matching change instead of valuing it a second time.
 */
export async function expectShopifyChange(tx: Tx, input: ExpectedChangeInput) {
  if (!Number.isInteger(input.quantity) || input.quantity === 0) return;
  await tx.insert(schema.shopifyExpectedChanges).values({
    variantId: input.variantId,
    warehouseId: input.warehouseId,
    quantity: input.quantity,
    originalQuantity: input.quantity,
    unitCost: input.unitCost == null ? null : input.unitCost.toFixed(4),
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    referenceNo: input.referenceNo,
  });
}

/**
 * Matches an on-hand change seen in Shopify against expected changes moving the same way, oldest first.
 * Returns the matched parts (each recorded against its document) and the change left unexplained.
 */
async function takeExpectedChanges(tx: Tx, variantId: string, warehouseId: string, delta: number) {
  const taken: { row: typeof schema.shopifyExpectedChanges.$inferSelect; quantity: number }[] = [];
  if (delta === 0) return { taken, rest: 0 };
  const sign = Math.sign(delta);
  const open = await tx
    .select()
    .from(schema.shopifyExpectedChanges)
    .where(
      and(
        eq(schema.shopifyExpectedChanges.variantId, variantId),
        eq(schema.shopifyExpectedChanges.warehouseId, warehouseId),
        sign > 0 ? gt(schema.shopifyExpectedChanges.quantity, 0) : sql`${schema.shopifyExpectedChanges.quantity} < 0`,
      ),
    )
    .orderBy(asc(schema.shopifyExpectedChanges.createdAt), asc(schema.shopifyExpectedChanges.id))
    .for("update");
  let rest = delta;
  for (const row of open) {
    if (rest === 0) break;
    const q = sign > 0 ? Math.min(row.quantity, rest) : Math.max(row.quantity, rest);
    taken.push({ row, quantity: q });
    rest -= q;
    const left = row.quantity - q;
    await tx
      .update(schema.shopifyExpectedChanges)
      .set({ quantity: left, settledAt: left === 0 ? new Date() : null })
      .where(eq(schema.shopifyExpectedChanges.id, row.id));
  }
  return { taken, rest };
}

/** True once Finance has posted the opening stock value (Dr 1200 / Cr 3900). */
export async function openingInventoryPosted(tx: DbOrTx): Promise<boolean> {
  const [row] = await tx
    .select({ id: schema.journalEntries.id })
    .from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.sourceType, "opening_inventory"), eq(schema.journalEntries.sourceId, "initial")))
    .limit(1);
  return !!row;
}

export type ShopifyQuantities = { available: number; onHand: number; committed: number; reserved: number; damaged: number; incoming: number };

/**
 * Applies an authoritative Shopify inventory level to a Shopify-location warehouse.
 * Any on-hand difference not already explained by recorded sales/returns becomes a "shopify_sync"
 * movement (or "opening" the first time the level is seen).
 */
export async function applyShopifyLevel(
  tx: Tx,
  input: { variantId: string; warehouseId: string; q: ShopifyQuantities; updatedAt: Date; inventoryItemId: string; locationId: string; firstSeenAt?: Date | null },
) {
  const [existing] = await tx
    .select()
    .from(schema.stockLevels)
    .where(and(eq(schema.stockLevels.variantId, input.variantId), eq(schema.stockLevels.warehouseId, input.warehouseId)))
    .limit(1);

  if (existing?.shopifySyncedAt && existing.shopifySyncedAt.getTime() > input.updatedAt.getTime()) {
    return { changed: false }; // an older snapshot arrived late; never overwrite newer data
  }

  // The first level seen is opening stock, valued later by Finance (Accounting → Opening inventory). Once that
  // opening value is in the ledger, stock first seen afterwards (a new product added in Shopify with units on
  // hand) is a Shopify-side increase like any other and is posted at cost.
  const isFirst = !existing?.shopifySyncedAt && !(await openingInventoryPosted(tx));
  let delta = input.q.onHand - (existing?.onHand ?? 0);
  if (delta !== 0 && !isFirst) {
    // Units a cost-only receipt or return has already costed and posted: record them against that document,
    // with no further ledger value, and treat only what is left as a Shopify-side change.
    const { taken, rest } = await takeExpectedChanges(tx, input.variantId, input.warehouseId, delta);
    for (const t of taken) {
      const receipt = t.row.sourceType === "grn";
      await recordMovement(tx, {
        variantId: input.variantId,
        warehouseId: input.warehouseId,
        type: receipt ? "purchase_receipt" : "purchase_return",
        quantity: t.quantity,
        unitCost: t.row.unitCost == null ? null : Number(t.row.unitCost),
        date: input.updatedAt,
        referenceType: t.row.sourceType,
        referenceId: t.row.sourceId,
        referenceNo: t.row.referenceNo,
        note: receipt ? `Received in Shopify against ${t.row.referenceNo} (costed when the receipt was posted)` : `Removed in Shopify for ${t.row.referenceNo} (costed when the return was posted)`,
        source: "shopify",
        idempotencyKey: `shopify-expected:${t.row.id}:${input.updatedAt.toISOString()}:${input.q.onHand}`,
        allowNegative: true,
      });
      if (receipt) {
        await addLayer(tx, { variantId: input.variantId, quantity: t.quantity, unitCost: t.row.unitCost == null ? null : Number(t.row.unitCost), receivedAt: input.updatedAt, sourceType: "grn", sourceId: t.row.sourceId });
      } else {
        await consumeLayers(tx, input.variantId, -t.quantity);
      }
    }
    delta = rest;
  }
  if (delta !== 0) {
    const { cost } = await currentUnitCost(tx, input.variantId);
    const mv = await recordMovement(tx, {
      variantId: input.variantId,
      warehouseId: input.warehouseId,
      type: isFirst ? "opening" : "shopify_sync",
      quantity: delta,
      unitCost: cost,
      date: input.updatedAt,
      referenceType: "shopify",
      referenceId: input.inventoryItemId,
      note: isFirst ? "Opening quantity imported from Shopify" : `Shopify on-hand changed to ${input.q.onHand} (not explained by synced orders)`,
      source: "shopify",
      idempotencyKey: `shopify-level:${input.inventoryItemId}:${input.locationId}:${input.updatedAt.toISOString()}:${input.q.onHand}`,
      allowNegative: true,
    });
    if (mv && !isFirst && (await getSettings("accounting", tx)).autoPostShopify) {
      await postShopifyStockDay(tx, localDate(input.updatedAt));
    }
    if (isFirst && delta > 0) {
      // On the first import, orders synced earlier may have taken on-hand below zero (sales of stock the ERP
      // had not seen yet). Only the units Shopify says are on the shelf now become an opening cost layer.
      const qty = Math.min(delta, Math.max(input.q.onHand, 0));
      const { cost } = await currentUnitCost(tx, input.variantId);
      if (qty > 0) await addLayer(tx, { variantId: input.variantId, quantity: qty, unitCost: cost, receivedAt: input.firstSeenAt ?? input.updatedAt, sourceType: "opening" });
    } else {
      await syncLayersForDelta(tx, input.variantId, delta, input.updatedAt, "shopify_sync");
    }
  }

  await tx
    .update(schema.stockLevels)
    .set({
      onHand: input.q.onHand,
      available: input.q.available,
      committed: input.q.committed,
      reserved: input.q.reserved,
      damaged: Math.max(0, input.q.damaged),
      incoming: input.q.incoming,
      shopifySyncedAt: input.updatedAt,
      updatedAt: new Date(),
    })
    .where(and(eq(schema.stockLevels.variantId, input.variantId), eq(schema.stockLevels.warehouseId, input.warehouseId)));
  return { changed: delta !== 0 };
}
