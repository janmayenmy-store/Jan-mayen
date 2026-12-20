import { z } from "zod";
import { HttpError, route, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { approveRequest, cancelRequest, rejectRequest } from "@/lib/services/approvals";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(500).nullable().optional() }),
  z.object({ action: z.literal("reject"), reason: z.string().trim().min(3, "Give the reason for rejecting it").max(500) }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(500).nullable().optional() }),
]);

/** Approve (posts the document), reject (with a reason) or cancel (the requester only) an approval request. */
export const POST = route({ permission: "accounting.view", body }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "cancel") {
    const r = await cancelRequest(id, user, body.reason);
    return { ok: true, message: `${r.requestNo} cancelled.` };
  }
  if (!can(user.role, "accounting.approve")) throw new HttpError(403, "Only a Finance Manager, a Director or the Super Administrator can decide on approval requests");
  if (body.action === "reject") {
    const r = await rejectRequest(id, user, body.reason);
    return { ok: true, message: `${r.requestNo} rejected.` };
  }
  const { request, result } = await approveRequest(id, user, body.note);
  return { ok: true, message: `${request.requestNo} approved. ${result.message}`, redirect: result.href };
});
