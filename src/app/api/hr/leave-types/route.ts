import { route } from "@/lib/api";
import { saveLeaveType } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage" }, async ({ req, user }) => {
  const r = await saveLeaveType(user.id, null, await req.json());
  return { id: r.id, message: "Leave type added." };
});
