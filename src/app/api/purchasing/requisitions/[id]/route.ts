import { z } from "zod";
import { HttpError, route, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { convertRequisition, setRequisitionStatus } from "@/lib/services/purchasing";

export const POST = route({ permission: "purchasing.manage", body: z.object({ action: z.enum(["submit", "approve", "reject", "convert"]) }) }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "convert") {
    const created = await convertRequisition(id, user.id);
    return { ok: true, message: `Draft purchase order${created.length === 1 ? "" : "s"} ${created.join(", ")} created. Confirm prices before approving.` };
  }
  if ((body.action === "approve" || body.action === "reject") && !can(user.role, "purchasing.approve")) throw new HttpError(403, "Only a purchasing approver can do this");
  await setRequisitionStatus(id, user.id, body.action);
  return { ok: true, message: body.action === "submit" ? "Submitted for approval." : body.action === "approve" ? "Approved." : "Rejected." };
});
