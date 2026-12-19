import { z } from "zod";
import { HttpError, route, zUuid } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { deleteRuleSet, importContributionTable, updateRuleSet, verifyRuleSet } from "@/lib/services/payroll/payroll";

export const PUT = route({ permission: "payroll.manage" }, async ({ params, req, user }) => {
  await updateRuleSet(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: "Saved. The rule set must be verified again before payroll can be approved." };
});

export const DELETE = route({ permission: "payroll.manage" }, async ({ params, user }) => {
  await deleteRuleSet(user.id, zUuid.parse(params.id));
  return { ok: true, message: "Deleted.", redirect: "/hr/setup" };
});

const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("verify"), note: z.string().trim().max(2000) }),
  z.object({ action: z.literal("import"), kind: z.enum(["socso", "eis", "lindung"]), text: z.string().max(100_000) }),
]);

export const POST = route({ permission: "payroll.manage", body: action }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "verify") {
    if (!can(user.role, "payroll.approve")) throw new HttpError(403, "Only a payroll approver can verify statutory rules");
    await verifyRuleSet(user.id, id, body.note);
    return { ok: true, message: "Marked as verified." };
  }
  const r = await importContributionTable(user.id, id, body.kind, body.text);
  return { ok: true, message: `${r.rows} bands imported. Verify the rule set again.` };
});
