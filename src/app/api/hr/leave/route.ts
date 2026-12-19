import { route } from "@/lib/api";
import { createLeaveRequest } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage" }, async ({ req, user }) => {
  const r = await createLeaveRequest(user.id, await req.json());
  return { id: r.id, message: `Leave recorded (${r.days} day${r.days === 1 ? "" : "s"}), pending approval.` };
});
