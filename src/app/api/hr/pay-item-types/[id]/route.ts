import { route, zUuid } from "@/lib/api";
import { savePayItemType } from "@/lib/services/payroll/payroll";

export const PATCH = route({ permission: "payroll.manage" }, async ({ params, req, user }) => {
  await savePayItemType(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: "Saved." };
});
