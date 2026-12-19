import { HttpError, route, zUuid } from "@/lib/api";
import { cancelClaim, employeeForUser } from "@/lib/services/hr";

export const POST = route({ permission: "self.service" }, async ({ params, user }) => {
  const emp = await employeeForUser(user.id);
  if (!emp) throw new HttpError(403, "Your login is not linked to an employee record");
  await cancelClaim(user.id, zUuid.parse(params.id), { ownEmployeeId: emp.id });
  return { ok: true, message: "Cancelled." };
});
