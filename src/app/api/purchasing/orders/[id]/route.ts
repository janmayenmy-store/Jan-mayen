import { z } from "zod";
import { HttpError, route, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { setPurchaseOrderStatus, updatePurchaseOrder } from "@/lib/services/purchasing";
import { PURCHASE_ORDER_SCHEMA } from "@/lib/services/purchasing-schemas";

export const PUT = route({ permission: "purchasing.manage", body: PURCHASE_ORDER_SCHEMA }, async ({ params, body, user }) => {
  await updatePurchaseOrder(zUuid.parse(params.id), user.id, body);
  return { ok: true, message: "Saved." };
});

const LABEL = { approve: "Approved.", send: "Marked as sent to the supplier.", cancel: "Cancelled.", close: "Closed. Remaining quantities will not be received." } as const;

export const POST = route({ permission: "purchasing.manage", body: z.object({ action: z.enum(["approve", "send", "cancel", "close"]) }) }, async ({ params, body, user }) => {
  if (body.action === "approve" && !can(user.role, "purchasing.approve")) throw new HttpError(403, "Only a purchasing approver can approve purchase orders");
  await setPurchaseOrderStatus(zUuid.parse(params.id), user.id, body.action);
  return { ok: true, message: LABEL[body.action] };
});
