import type { Tone } from "@/components/ui";

/** Display helpers for Shopify order statuses. */
export const financialTone = (s: string | null): Tone =>
  s === "PAID" ? "positive" : s === "REFUNDED" || s === "VOIDED" ? "negative" : s === "PARTIALLY_REFUNDED" || s === "PENDING" || s === "AUTHORIZED" || s === "PARTIALLY_PAID" ? "caution" : "neutral";
export const fulfilmentTone = (s: string | null): Tone => (s === "FULFILLED" ? "positive" : s === "PARTIALLY_FULFILLED" ? "caution" : "neutral");
/** "PARTIALLY_REFUNDED" → "Partially refunded" */
export const label = (s: string | null | undefined) => (s ? s.replace(/_/g, " ").toLowerCase().replace(/^./, (c) => c.toUpperCase()) : "—");
