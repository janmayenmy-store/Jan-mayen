import { z } from "zod";
import { HttpError, route, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { cancelLeave, decideLeave } from "@/lib/services/hr";

export const POST = route(
  { permission: "hr.view", body: z.object({ action: z.enum(["approve", "reject", "cancel"]), note: z.string().trim().max(300).nullish() }) },
  async ({ params, body, user }) => {
    const id = zUuid.parse(params.id);
    if (body.action === "cancel") {
      if (!can(user.role, "hr.manage")) throw new HttpError(403, "You do not have permission for this action");
      await cancelLeave(user.id, id);
      return { ok: true, message: "Leave cancelled." };
    }
    if (!can(user.role, "hr.approve")) throw new HttpError(403, "You do not have permission to approve leave");
    await decideLeave(user.id, id, body.action === "approve" ? "approved" : "rejected", body.note);
    return { ok: true, message: body.action === "approve" ? "Approved." : "Rejected." };
  },
);
