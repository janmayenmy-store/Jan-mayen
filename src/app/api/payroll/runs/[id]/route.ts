import { z } from "zod";
import { HttpError, route, zDate, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { approveRun, deleteDraftRun, recalculateRun, recordRemittance, recordSalaryPayment, regenerateRun, voidRun } from "@/lib/services/payroll/payroll";

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("regenerate") }),
  z.object({ action: z.literal("recalculate") }),
  z.object({ action: z.literal("approve") }),
  z.object({ action: z.literal("pay"), date: zDate, bankAccountId: zUuid }),
  z.object({ action: z.literal("remit"), agency: z.enum(["epf", "socso", "eis", "pcb", "zakat", "hrd"]), date: zDate, bankAccountId: zUuid, reference: z.string().trim().max(80).nullish() }),
  z.object({ action: z.literal("void"), reason: z.string().trim().max(300) }),
]);

export const POST = route({ permission: "payroll.manage", body: action }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  const approver = ["approve", "pay", "remit", "void"].includes(body.action);
  if (approver && !can(user.role, "payroll.approve")) throw new HttpError(403, "Only a payroll approver can do this");
  switch (body.action) {
    case "regenerate":
      await regenerateRun(user.id, id);
      return { ok: true, message: "Rebuilt from current employee records, leave and claims." };
    case "recalculate": {
      const r = await recalculateRun(user.id, id);
      return { ok: true, message: r.changed.length ? `Recalculated: ${r.changed.length} employee(s) changed.` : "Recalculated: no changes." };
    }
    case "approve": {
      const r = await approveRun(user.id, id);
      return { ok: true, message: `Approved and posted${r.entryNo ? ` (${r.entryNo})` : ""}.` };
    }
    case "pay":
      await recordSalaryPayment(user.id, id, body);
      return { ok: true, message: "Salary payment recorded." };
    case "remit":
      await recordRemittance(user.id, id, body);
      return { ok: true, message: "Remittance recorded." };
    case "void":
      await voidRun(user.id, id, body.reason);
      return { ok: true, message: "Run voided and its journal reversed." };
  }
});

export const DELETE = route({ permission: "payroll.manage" }, async ({ params, user }) => {
  await deleteDraftRun(user.id, zUuid.parse(params.id));
  return { ok: true, message: "Draft deleted.", redirect: "/hr/payroll" };
});
