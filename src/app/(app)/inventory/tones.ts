import type { Tone } from "@/components/ui";

export const docTone = (s: string): Tone =>
  s === "posted" || s === "received" ? "positive" : s === "draft" || s === "counting" ? "caution" : s === "in_transit" ? "info" : "neutral";

export const MOVEMENT_LABEL: Record<string, string> = {
  opening: "Opening stock",
  sale: "Sale",
  return: "Return",
  purchase_receipt: "Goods received",
  purchase_return: "Returned to supplier",
  adjustment: "Adjustment",
  transfer_out: "Transfer out",
  transfer_in: "Transfer in",
  stocktake: "Stocktake",
  damage: "Damaged",
  write_off: "Write-off",
  shopify_sync: "Shopify sync",
};
