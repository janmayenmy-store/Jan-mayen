import { route } from "@/lib/api";
import { savePayItemType } from "@/lib/services/payroll/payroll";

export const POST = route({ permission: "payroll.manage" }, async ({ req, user }) => {
  const r = await savePayItemType(user.id, null, await req.json());
  return { id: r.id, message: "Pay item added." };
});
