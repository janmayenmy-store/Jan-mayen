import { route } from "@/lib/api";
import { createEmployee } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage" }, async ({ req, user }) => {
  const res = await createEmployee(user.id, await req.json());
  return { id: res.id, message: `${res.employeeNo} created.` };
});
