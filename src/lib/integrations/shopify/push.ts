/**
 * Optional stock push to Shopify (Settings → Inventory → "push" mode).
 *
 * Only ERP-originated movements at Shopify-location warehouses are pushed (goods receipts, adjustments,
 * transfers, stocktake corrections). Each push is a *delta* with a compare-and-set guard
 * (changeFromQuantity) and an idempotency key, so:
 *   - a concurrent sale in Shopify is never overwritten (the push is retried against the fresh quantity),
 *   - a retried request is applied at most once.
 * Sales, refunds and Shopify-side edits are never pushed back.
 */
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications";
import { requireShopifyClient } from "./client";
import { quantities } from "./mappers";
import * as Q from "./queries";
import type { SInventoryLevel } from "./types";

const REASONS: Record<string, string> = {
  purchase_receipt: "received",
  adjustment: "correction",
  damage: "damaged",
  write_off: "shrinkage",
  stocktake: "cycle_count_available",
  transfer_in: "movement_received",
  transfer_out: "movement_created",
  opening: "correction",
  // Shopify has no "returned to vendor" reason; the movement number in the reference identifies the return.
  purchase_return: "correction",
};

type AdjustResult = { inventoryAdjustQuantities: { inventoryAdjustmentGroup: { id: string } | null; userErrors: { field: string[] | null; message: string; code: string | null }[] } };

export async function pushMovementToShopify(movementId: number): Promise<"pushed" | "failed" | "skipped"> {
  const [m] = await db()
    .select({
      id: schema.stockMovements.id,
      movementNo: schema.stockMovements.movementNo,
      type: schema.stockMovements.movementType,
      quantity: schema.stockMovements.quantity,
      status: schema.stockMovements.shopifyPushStatus,
      referenceNo: schema.stockMovements.referenceNo,
      itemId: schema.variants.shopifyInventoryItemId,
      locationId: schema.warehouses.shopifyLocationId,
      variantTitle: schema.variants.title,
    })
    .from(schema.stockMovements)
    .innerJoin(schema.variants, eq(schema.variants.id, schema.stockMovements.variantId))
    .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.stockMovements.warehouseId))
    .where(eq(schema.stockMovements.id, movementId))
    .limit(1);
  if (!m || m.status === "pushed" || m.status === "not_applicable" || !m.itemId || !m.locationId || m.quantity === 0) return "skipped";

  const client = await requireShopifyClient();
  let lastError = "";
  for (let attempt = 1; attempt <= 3; attempt++) {
    const lv = await client.request<{ inventoryItem: { inventoryLevels: { nodes: SInventoryLevel[] } } | null }>(Q.INVENTORY_ITEM_LEVELS_QUERY, { id: m.itemId });
    const level = lv.inventoryItem?.inventoryLevels.nodes.find((l) => l.location.id === m.locationId);
    if (!level) {
      lastError = "The item is not stocked at this Shopify location. Activate it at the location in Shopify first.";
      break;
    }
    const current = quantities(level.quantities).available;
    const res = await client.request<AdjustResult>(Q.INVENTORY_ADJUST_MUTATION, {
      key: `jm-movement-${m.id}`,
      input: {
        name: "available",
        reason: REASONS[m.type] ?? "correction",
        referenceDocumentUri: `gid://jan-mayen-erp/StockMovement/${m.movementNo}`,
        changes: [{ inventoryItemId: m.itemId, locationId: m.locationId, delta: m.quantity, changeFromQuantity: current }],
      },
    });
    const errs = res.inventoryAdjustQuantities.userErrors;
    if (!errs.length) {
      await db().update(schema.stockMovements).set({ shopifyPushStatus: "pushed" }).where(eq(schema.stockMovements.id, m.id));
      return "pushed";
    }
    lastError = errs.map((e) => e.message).join("; ");
    const stale = errs.some((e) => e.code === "CHANGE_FROM_QUANTITY_STALE");
    if (!stale) break; // a real validation error: retrying won't help
  }

  await db().update(schema.stockMovements).set({ shopifyPushStatus: "failed" }).where(eq(schema.stockMovements.id, m.id));
  logger.warn("shopify.stock_push_failed", { movement: m.movementNo, error: lastError });
  await notify({
    type: "stock_push_failed",
    severity: "warning",
    title: `Stock change ${m.movementNo} was not applied in Shopify`,
    body: `${m.variantTitle}: ${lastError}. The next inventory sync will show Shopify's quantity; retry from Inventory → Movements.`,
    entityType: "stock_movement",
    entityId: String(m.id),
    permission: "inventory.manage",
    dedupeKey: `stock_push_failed:${m.id}`,
  });
  return "failed";
}
