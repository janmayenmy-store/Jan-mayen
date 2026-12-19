import { z } from "zod";
import { route, zDate, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { setEmployeeStatus, updateEmployee } from "@/lib/services/hr";

/** Salary and statutory fields need payroll rights; sensitive identifiers need hr.pii (silently ignored otherwise). */
export const PATCH = route({ permission: ["hr.manage", "payroll.manage"] }, async ({ params, req, user }) => {
  await updateEmployee(user.id, zUuid.parse(params.id), await req.json(), { canEditPii: can(user.role, "hr.pii") });
  return { ok: true, message: "Saved." };
});

export const POST = route(
  {
    permission: "hr.manage",
    body: z.object({ status: z.enum(["active", "resigned", "terminated", "retired"]), terminationDate: zDate.nullish(), reason: z.string().trim().max(300).nullish() }),
  },
  async ({ params, body, user }) => {
    await setEmployeeStatus(user.id, zUuid.parse(params.id), body);
    return { ok: true, message: body.status === "active" ? "Employee reinstated." : "Employment end recorded." };
  },
);
