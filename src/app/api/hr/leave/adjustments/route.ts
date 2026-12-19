import { route } from "@/lib/api";
import { addLeaveAdjustment } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage" }, async ({ req, user }) => {
  await addLeaveAdjustment(user.id, await req.json());
  return { ok: true, message: "Balance adjusted." };
});
