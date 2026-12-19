import { route } from "@/lib/api";
import { createBankAccount } from "@/lib/services/accounting-setup";

export const POST = route({ permission: "accounting.manage" }, async ({ req, user }) => {
  const b = await createBankAccount(user.id, await req.json());
  return { id: b.id, message: `Added ${b.name}.` };
});
