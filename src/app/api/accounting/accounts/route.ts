import { route } from "@/lib/api";
import { createAccount } from "@/lib/services/accounting-setup";

export const POST = route({ permission: "accounting.manage" }, async ({ req, user }) => {
  const acc = await createAccount(user.id, await req.json());
  return { id: acc.id, message: `Added ${acc.code} ${acc.name}.` };
});
