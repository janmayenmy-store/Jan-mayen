import { z } from "zod";
import { optText } from "@/lib/form-schemas";
import { ADJUSTMENT_REASONS, type AdjustmentReason } from "./inventory-ops";

/** Request schemas for the inventory APIs. Blank form values arrive as null. */

const reasons = Object.keys(ADJUSTMENT_REASONS) as [AdjustmentReason, ...AdjustmentReason[]];

export const ADJUSTMENT_SCHEMA = z.object({
  warehouseId: z.string().uuid("Choose a warehouse"),
  reason: z.enum(reasons),
  note: optText(1000).transform((v) => v ?? undefined),
  lines: z
    .array(z.object({ variantId: z.string().uuid("Pick a product"), quantity: z.number().int("Whole units only").refine((v) => v !== 0, "Cannot be zero"), note: optText(300).transform((v) => v ?? undefined) }))
    .min(1, "Add at least one item"),
});

export const TRANSFER_SCHEMA = z.object({
  fromWarehouseId: z.string().uuid("Choose where the stock leaves from"),
  toWarehouseId: z.string().uuid("Choose where it goes"),
  note: optText(1000).transform((v) => v ?? undefined),
  lines: z.array(z.object({ variantId: z.string().uuid("Pick a product"), quantity: z.number().int("Whole units only").positive("Must be more than zero") })).min(1, "Add at least one item"),
});

export const STOCKTAKE_SCHEMA = z.object({
  warehouseId: z.string().uuid("Choose a warehouse"),
  note: optText(1000).transform((v) => v ?? undefined),
  /** Count only products whose title, type, collection or vendor contains this text. */
  productQuery: optText(100),
});
