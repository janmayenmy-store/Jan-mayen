import { route } from "@/lib/api";
import { createRun } from "@/lib/services/payroll/payroll";

export const POST = route({ permission: "payroll.manage" }, async ({ req, user }) => {
  const r = await createRun(user.id, await req.json());
  return { id: r.id, message: `${r.runNo} prepared.`, redirect: `/hr/payroll/${r.id}` };
});
