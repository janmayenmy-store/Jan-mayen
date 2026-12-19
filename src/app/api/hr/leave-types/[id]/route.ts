import { route, zUuid } from "@/lib/api";
import { saveLeaveType } from "@/lib/services/hr";

export const PATCH = route({ permission: "hr.manage" }, async ({ params, req, user }) => {
  await saveLeaveType(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: "Saved." };
});
