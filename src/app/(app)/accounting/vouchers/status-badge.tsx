import { Badge } from "@/components/ui";
import type { VoucherStatus } from "@/lib/db/schema";
import { VOUCHER_STATUSES } from "@/lib/services/vouchers";

const TONE: Record<VoucherStatus, "negative" | "caution" | "neutral" | "info" | "positive"> = {
  draft: "neutral",
  submitted: "caution",
  approved: "info",
  rejected: "negative",
  cancelled: "neutral",
  paid: "positive",
  void: "negative",
};

export function VoucherStatusBadge({ status }: { status: VoucherStatus }) {
  return <Badge tone={TONE[status]}>{VOUCHER_STATUSES[status]}</Badge>;
}
