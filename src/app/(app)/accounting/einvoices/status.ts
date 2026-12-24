import type { Tone } from "@/components/ui";

export const STATUS_LABEL: Record<string, string> = {
  draft: "Draft",
  ready: "Ready",
  submitted: "Submitted",
  valid: "Valid",
  invalid: "Invalid",
  cancelled: "Cancelled",
  rejection_requested: "Buyer asked to reject",
};

export const STATUS_TONE: Record<string, Tone> = {
  draft: "caution",
  ready: "info",
  submitted: "info",
  valid: "positive",
  invalid: "negative",
  cancelled: "neutral",
  rejection_requested: "caution",
};
