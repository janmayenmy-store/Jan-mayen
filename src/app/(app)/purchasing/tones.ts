import type { Tone } from "@/components/ui";
import { localDate } from "@/lib/dates";

export const poTone = (s: string): Tone =>
  s === "received" || s === "closed" ? "positive" : s === "draft" ? "caution" : s === "cancelled" ? "neutral" : s === "partially_received" ? "info" : "info";
export const reqTone = (s: string): Tone => (s === "approved" || s === "converted" ? "positive" : s === "submitted" ? "caution" : s === "rejected" ? "negative" : "neutral");
export const grnTone = (s: string): Tone => (s === "posted" ? "positive" : s === "draft" ? "caution" : "neutral");
export const invoiceTone = (s: string, due?: string | null): Tone =>
  s === "paid" ? "positive" : s === "void" ? "neutral" : s === "draft" ? "caution" : due && due < localDate() ? "negative" : "info";
export const returnTone = (s: string): Tone => (s === "posted" ? "positive" : s === "draft" ? "caution" : "neutral");
export const creditTone = (s: string): Tone => (s === "applied" ? "positive" : s === "draft" ? "caution" : s === "void" ? "neutral" : "info");
