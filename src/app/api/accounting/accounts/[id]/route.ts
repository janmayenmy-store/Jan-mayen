import { route, zUuid } from "@/lib/api";
import { updateAccount } from "@/lib/services/accounting-setup";

export const PATCH = route({ permission: "accounting.manage" }, async ({ params, req, user }) => {
  const acc = await updateAccount(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: acc.isActive ? "Saved." : "Account deactivated." };
});
