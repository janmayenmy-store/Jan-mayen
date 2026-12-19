import { HttpError, route } from "@/lib/api";
import { createClaim, employeeForUser } from "@/lib/services/hr";

export const POST = route({ permission: "self.service" }, async ({ req, user }) => {
  const emp = await employeeForUser(user.id);
  if (!emp) throw new HttpError(403, "Your login is not linked to an employee record. Ask HR to link it.");
  const body = (await req.json()) as Record<string, unknown>;
  const r = await createClaim(user.id, { ...body, employeeId: emp.id }, { selfService: true });
  return { id: r.id, message: `${r.claimNo} submitted.` };
});
