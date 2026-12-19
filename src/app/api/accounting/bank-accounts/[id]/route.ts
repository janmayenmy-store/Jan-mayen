import { route, zUuid } from "@/lib/api";
import { updateBankAccount } from "@/lib/services/accounting-setup";

export const PATCH = route({ permission: "accounting.manage" }, async ({ params, req, user }) => {
  const b = await updateBankAccount(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: b.isActive ? "Saved." : "Bank account deactivated." };
});
