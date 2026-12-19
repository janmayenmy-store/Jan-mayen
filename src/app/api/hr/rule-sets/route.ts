import { route } from "@/lib/api";
import { createRuleSet } from "@/lib/services/payroll/payroll";

export const POST = route({ permission: "payroll.manage" }, async ({ req, user }) => {
  const r = await createRuleSet(user.id, await req.json());
  return { id: r.id, message: "Rule set created as a draft." };
});
