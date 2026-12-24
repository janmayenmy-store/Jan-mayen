/**
 * Inventory documents: stock adjustments, transfers between warehouses and stocktakes.
 * Each posting writes stock movements and the matching ledger entry (valued at current average cost).
 *
 * Shopify-location warehouses can only be changed from the ERP in "push" mode; in "mirror" mode Shopify is
 * the source of truth for those quantities and the ERP refuses the change instead of silently diverging.
 */
import { and, eq, inArray, isNull, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { localDate } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { nextNumber } from "@/lib/sequences";
import { pushMovementToShopify } from "@/lib/integrations/shopify/push";
import { logger } from "@/lib/logger";
import { currentUnitCost, InventoryError, recordMovement, syncLayersForDelta } from "./inventory";
import { postEntry } from "./ledger";

export const ADJUSTMENT_REASONS = {
  correction: "Count correction",
  found: "Found stock",
  damage: "Damaged (kept on hand, unavailable)",
  write_off: "Write-off / lost",
  sample: "Sample / photoshoot",
  gift: "Gift / influencer seeding",
  other: "Other",
} as const;
export type AdjustmentReason = keyof typeof ADJUSTMENT_REASONS;

async function warehouseForWrite(tx: Tx, warehouseId: string, opts: { allowDamage?: boolean } = {}) {
  const [wh] = await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, warehouseId)).limit(1);
  if (!wh) throw new InventoryError("Warehouse not found");
  if (!wh.isActive) throw new InventoryError(`${wh.name} is inactive`);
  if (wh.type === "shopify_location") {
    const { shopifyStockMode } = await getSettings("inventory", tx);
    if (shopifyStockMode !== "push") {
      throw new InventoryError(
        `${wh.name} is a Shopify location in mirror mode, so its quantities come from Shopify. Adjust it in Shopify, or switch Settings → Inventory to push mode.`,
      );
    }
    if (opts.allowDamage === false) throw new InventoryError("Track damaged units at Shopify locations in Shopify (Inventory → Damaged). ERP warehouses support damage tracking directly.");
  }
  return { wh, push: wh.type === "shopify_location" };
}

async function valueSen(tx: Tx, variantId: string, qty: number) {
  const { cost } = await currentUnitCost(tx, variantId);
  return { unitCost: cost, value: cost == null ? 0 : Math.round(cost * 100 * Math.abs(qty)) };
}

export async function pushPending(movementIds: number[]) {
  for (const id of movementIds) {
    try {
      await pushMovementToShopify(id);
    } catch (err) {
      logger.warn("inventory.push_error", { id, error: String(err) });
      await db().update(schema.stockMovements).set({ shopifyPushStatus: "failed" }).where(eq(schema.stockMovements.id, id));
    }
  }
}

/* ───────────── Adjustments ───────────── */

export async function createAdjustment(userId: string, input: { warehouseId: string; reason: AdjustmentReason; note?: string; lines: { variantId: string; quantity: number; note?: string }[] }) {
  if (!input.lines.length) throw new InventoryError("Add at least one item");
  for (const l of input.lines) {
    if (!Number.isInteger(l.quantity) || l.quantity === 0) throw new InventoryError("Each line needs a non-zero whole quantity");
    if (["damage", "write_off", "sample", "gift"].includes(input.reason) && l.quantity < 0) throw new InventoryError("Enter positive quantities for damage, write-off, sample and gift adjustments");
  }
  return db().transaction(async (tx) => {
    const adjustmentNo = await nextNumber(tx, "ADJ");
    const [adj] = await tx.insert(schema.stockAdjustments).values({ adjustmentNo, warehouseId: input.warehouseId, reason: input.reason, note: input.note, createdBy: userId }).returning();
    await tx.insert(schema.stockAdjustmentLines).values(input.lines.map((l) => ({ adjustmentId: adj.id, variantId: l.variantId, quantity: l.quantity, note: l.note })));
    return adj;
  });
}

export async function postAdjustment(id: string, userId: string) {
  const toPush: number[] = [];
  const result = await db().transaction(async (tx) => {
    const [adj] = await tx.select().from(schema.stockAdjustments).where(eq(schema.stockAdjustments.id, id)).for("update").limit(1);
    if (!adj) throw new InventoryError("Adjustment not found");
    if (adj.status !== "draft") throw new InventoryError("This adjustment is already posted");
    const reason = adj.reason as AdjustmentReason;
    const { push } = await warehouseForWrite(tx, adj.warehouseId, { allowDamage: reason !== "damage" });
    const lines = await tx.select().from(schema.stockAdjustmentLines).where(eq(schema.stockAdjustmentLines.adjustmentId, id));
    let lossSen = 0; // positive = expense
    for (const l of lines) {
      const isDamage = reason === "damage";
      const delta = ["write_off", "sample", "gift"].includes(reason) ? -Math.abs(l.quantity) : isDamage ? 0 : l.quantity;
      const { unitCost, value } = await valueSen(tx, l.variantId, delta);
      const mv = await recordMovement(tx, {
        variantId: l.variantId,
        warehouseId: adj.warehouseId,
        type: isDamage ? "damage" : reason === "write_off" ? "write_off" : "adjustment",
        quantity: delta,
        damagedDelta: isDamage ? Math.abs(l.quantity) : 0,
        unitCost,
        referenceType: "adjustment",
        referenceId: adj.id,
        referenceNo: adj.adjustmentNo,
        note: [ADJUSTMENT_REASONS[reason], l.note].filter(Boolean).join(" — "),
        userId,
        pushPending: push && delta !== 0,
      });
      if (delta !== 0) await syncLayersForDelta(tx, l.variantId, delta, new Date(), "adjustment", adj.id);
      if (mv && push && delta !== 0) toPush.push(mv.id);
      lossSen += delta < 0 ? value : -value;
    }
    if (lossSen !== 0) {
      const expenseAccount = reason === "sample" || reason === "gift" ? ACC.samplesAndGifts : ACC.shrinkage;
      await postEntry(tx, {
        date: localDate(),
        description: `Stock adjustment ${adj.adjustmentNo} (${ADJUSTMENT_REASONS[reason]})`,
        sourceType: "stock_adjustment",
        sourceId: adj.id,
        lines:
          lossSen > 0
            ? [{ account: expenseAccount, debit: lossSen }, { account: ACC.inventory, credit: lossSen }]
            : [{ account: ACC.inventory, debit: -lossSen }, { account: expenseAccount, credit: -lossSen }],
        userId,
      });
    }
    await tx.update(schema.stockAdjustments).set({ status: "posted", postedBy: userId, postedAt: new Date() }).where(eq(schema.stockAdjustments.id, id));
    return { ...adj, status: "posted" as const };
  });
  await pushPending(toPush);
  return result;
}

export async function deleteAdjustment(id: string) {
  const [adj] = await db().select().from(schema.stockAdjustments).where(eq(schema.stockAdjustments.id, id)).limit(1);
  if (!adj) throw new InventoryError("Adjustment not found");
  if (adj.status !== "draft") throw new InventoryError("Posted adjustments cannot be deleted; post a new adjustment to correct them");
  await db().delete(schema.stockAdjustments).where(eq(schema.stockAdjustments.id, id));
  return adj;
}

/* ───────────── Transfers ───────────── */

export async function createTransfer(userId: string, input: { fromWarehouseId: string; toWarehouseId: string; note?: string; lines: { variantId: string; quantity: number }[] }) {
  if (input.fromWarehouseId === input.toWarehouseId) throw new InventoryError("Choose two different warehouses");
  if (!input.lines.length || input.lines.some((l) => !Number.isInteger(l.quantity) || l.quantity <= 0)) throw new InventoryError("Each line needs a positive whole quantity");
  return db().transaction(async (tx) => {
    const transferNo = await nextNumber(tx, "TRF");
    const [t] = await tx.insert(schema.stockTransfers).values({ transferNo, fromWarehouseId: input.fromWarehouseId, toWarehouseId: input.toWarehouseId, note: input.note, createdBy: userId }).returning();
    await tx.insert(schema.stockTransferLines).values(input.lines.map((l) => ({ transferId: t.id, variantId: l.variantId, quantity: l.quantity })));
    return t;
  });
}

export async function shipTransfer(id: string, userId: string) {
  const toPush: number[] = [];
  const res = await db().transaction(async (tx) => {
    const [t] = await tx.select().from(schema.stockTransfers).where(eq(schema.stockTransfers.id, id)).for("update").limit(1);
    if (!t) throw new InventoryError("Transfer not found");
    if (t.status !== "draft") throw new InventoryError("Only draft transfers can be shipped");
    const { push } = await warehouseForWrite(tx, t.fromWarehouseId);
    await warehouseForWrite(tx, t.toWarehouseId);
    const lines = await tx.select().from(schema.stockTransferLines).where(eq(schema.stockTransferLines.transferId, id));
    for (const l of lines) {
      const { cost: unitCost } = await currentUnitCost(tx, l.variantId);
      const mv = await recordMovement(tx, {
        variantId: l.variantId,
        warehouseId: t.fromWarehouseId,
        type: "transfer_out",
        quantity: -l.quantity,
        unitCost,
        referenceType: "transfer",
        referenceId: t.id,
        referenceNo: t.transferNo,
        userId,
        pushPending: push,
      });
      if (mv && push) toPush.push(mv.id);
    }
    await tx.update(schema.stockTransfers).set({ status: "in_transit", shippedAt: new Date() }).where(eq(schema.stockTransfers.id, id));
    return t;
  });
  await pushPending(toPush);
  return res;
}

export async function receiveTransfer(id: string, userId: string, received?: Record<string, number>) {
  const toPush: number[] = [];
  const res = await db().transaction(async (tx) => {
    const [t] = await tx.select().from(schema.stockTransfers).where(eq(schema.stockTransfers.id, id)).for("update").limit(1);
    if (!t) throw new InventoryError("Transfer not found");
    if (t.status !== "in_transit") throw new InventoryError("Only shipped transfers can be received");
    const { push } = await warehouseForWrite(tx, t.toWarehouseId);
    const lines = await tx.select().from(schema.stockTransferLines).where(eq(schema.stockTransferLines.transferId, id));
    let shortfallSen = 0;
    for (const l of lines) {
      const qty = received?.[l.id] ?? l.quantity;
      if (!Number.isInteger(qty) || qty < 0 || qty > l.quantity) throw new InventoryError("Received quantity must be between 0 and the shipped quantity");
      const { unitCost, value } = await valueSen(tx, l.variantId, l.quantity - qty);
      if (qty > 0) {
        const mv = await recordMovement(tx, {
          variantId: l.variantId,
          warehouseId: t.toWarehouseId,
          type: "transfer_in",
          quantity: qty,
          unitCost,
          referenceType: "transfer",
          referenceId: t.id,
          referenceNo: t.transferNo,
          userId,
          pushPending: push,
        });
        if (mv && push) toPush.push(mv.id);
      }
      if (qty < l.quantity) {
        shortfallSen += value;
        await syncLayersForDelta(tx, l.variantId, -(l.quantity - qty), new Date(), "transfer_shortfall", t.id);
      }
      await tx.update(schema.stockTransferLines).set({ receivedQuantity: qty }).where(eq(schema.stockTransferLines.id, l.id));
    }
    if (shortfallSen > 0) {
      await postEntry(tx, {
        date: localDate(),
        description: `Transfer ${t.transferNo}: units not received`,
        sourceType: "stock_transfer",
        sourceId: t.id,
        lines: [{ account: ACC.shrinkage, debit: shortfallSen }, { account: ACC.inventory, credit: shortfallSen }],
        userId,
      });
    }
    await tx.update(schema.stockTransfers).set({ status: "received", receivedAt: new Date() }).where(eq(schema.stockTransfers.id, id));
    return t;
  });
  await pushPending(toPush);
  return res;
}

export async function cancelTransfer(id: string) {
  const [t] = await db().select().from(schema.stockTransfers).where(eq(schema.stockTransfers.id, id)).limit(1);
  if (!t) throw new InventoryError("Transfer not found");
  if (t.status !== "draft") throw new InventoryError("Only draft transfers can be cancelled; receive a shipped transfer and record any shortfall instead");
  await db().update(schema.stockTransfers).set({ status: "cancelled" }).where(eq(schema.stockTransfers.id, id));
}

/* ───────────── Stocktakes ───────────── */

export async function createStocktake(userId: string, input: { warehouseId: string; note?: string; productIds?: string[] }) {
  return db().transaction(async (tx) => {
    await warehouseForWrite(tx, input.warehouseId);
    const stocktakeNo = await nextNumber(tx, "STK");
    const [st] = await tx.insert(schema.stocktakes).values({ stocktakeNo, warehouseId: input.warehouseId, note: input.note, createdBy: userId }).returning();
    const conds = [isNull(schema.variants.deletedAt), eq(schema.variants.tracked, true)];
    if (input.productIds?.length) conds.push(inArray(schema.variants.productId, input.productIds));
    const variants = await tx
      .select({ id: schema.variants.id, onHand: sql<number>`COALESCE(${schema.stockLevels.onHand}, 0)::int` })
      .from(schema.variants)
      .leftJoin(schema.stockLevels, and(eq(schema.stockLevels.variantId, schema.variants.id), eq(schema.stockLevels.warehouseId, input.warehouseId)))
      .where(and(...conds));
    if (!variants.length) throw new InventoryError("No tracked variants to count");
    await tx.insert(schema.stocktakeLines).values(variants.map((v) => ({ stocktakeId: st.id, variantId: v.id, systemQty: Number(v.onHand) })));
    return st;
  });
}

export async function saveCounts(id: string, counts: { lineId: string; countedQty: number | null }[]) {
  await db().transaction(async (tx) => {
    const [st] = await tx.select().from(schema.stocktakes).where(eq(schema.stocktakes.id, id)).limit(1);
    if (!st || st.status !== "counting") throw new InventoryError("This stocktake is not open for counting");
    for (const c of counts) {
      if (c.countedQty !== null && (!Number.isInteger(c.countedQty) || c.countedQty < 0)) throw new InventoryError("Counts must be whole numbers ≥ 0");
      await tx
        .update(schema.stocktakeLines)
        .set({ countedQty: c.countedQty })
        .where(and(eq(schema.stocktakeLines.id, c.lineId), eq(schema.stocktakeLines.stocktakeId, id)));
    }
  });
}

export async function cancelStocktake(id: string) {
  const [st] = await db().select().from(schema.stocktakes).where(eq(schema.stocktakes.id, id)).limit(1);
  if (!st) throw new InventoryError("Stocktake not found");
  if (st.status !== "counting") throw new InventoryError("Only open stocktakes can be cancelled");
  await db().update(schema.stocktakes).set({ status: "cancelled" }).where(eq(schema.stocktakes.id, id));
  return st;
}

/** Sets on-hand to the counted quantity for every counted line (uncounted lines are left unchanged). */
export async function postStocktake(id: string, userId: string) {
  const toPush: number[] = [];
  const res = await db().transaction(async (tx) => {
    const [st] = await tx.select().from(schema.stocktakes).where(eq(schema.stocktakes.id, id)).for("update").limit(1);
    if (!st) throw new InventoryError("Stocktake not found");
    if (st.status !== "counting") throw new InventoryError("This stocktake is already closed");
    const { push } = await warehouseForWrite(tx, st.warehouseId);
    const lines = await tx.select().from(schema.stocktakeLines).where(eq(schema.stocktakeLines.stocktakeId, id));
    let lossSen = 0;
    let adjusted = 0;
    for (const l of lines) {
      if (l.countedQty == null) continue;
      const [lvl] = await tx
        .select({ onHand: schema.stockLevels.onHand })
        .from(schema.stockLevels)
        .where(and(eq(schema.stockLevels.variantId, l.variantId), eq(schema.stockLevels.warehouseId, st.warehouseId)))
        .limit(1);
      const delta = l.countedQty - (lvl?.onHand ?? 0);
      if (delta === 0) continue;
      const { unitCost, value } = await valueSen(tx, l.variantId, delta);
      const mv = await recordMovement(tx, {
        variantId: l.variantId,
        warehouseId: st.warehouseId,
        type: "stocktake",
        quantity: delta,
        unitCost,
        referenceType: "stocktake",
        referenceId: st.id,
        referenceNo: st.stocktakeNo,
        note: `Counted ${l.countedQty}`,
        userId,
        allowNegative: false,
        pushPending: push,
      });
      await syncLayersForDelta(tx, l.variantId, delta, new Date(), "stocktake", st.id);
      if (mv && push) toPush.push(mv.id);
      lossSen += delta < 0 ? value : -value;
      adjusted++;
    }
    if (lossSen !== 0) {
      await postEntry(tx, {
        date: localDate(),
        description: `Stocktake ${st.stocktakeNo} variance`,
        sourceType: "stocktake",
        sourceId: st.id,
        lines:
          lossSen > 0
            ? [{ account: ACC.shrinkage, debit: lossSen }, { account: ACC.inventory, credit: lossSen }]
            : [{ account: ACC.inventory, debit: -lossSen }, { account: ACC.shrinkage, credit: -lossSen }],
        userId,
      });
    }
    await tx.update(schema.stocktakes).set({ status: "posted", postedBy: userId, postedAt: new Date() }).where(eq(schema.stocktakes.id, id));
    return { stocktakeNo: st.stocktakeNo, adjusted, varianceValueSen: -lossSen };
  });
  await pushPending(toPush);
  return res;
}
