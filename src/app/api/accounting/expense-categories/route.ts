import { route } from "@/lib/api";
import { createExpenseCategory } from "@/lib/services/expense-categories";

export const POST = route({ permission: "accounting.manage" }, async ({ req, user }) => {
  const { category, account, createdAccount } = await createExpenseCategory(user.id, await req.json());
  return {
    id: category.id,
    message: createdAccount ? `Added ${account.code} ${account.name} to the chart of accounts and as a category.` : `Added ${category.name}, posting to ${account.code} ${account.name}.`,
  };
});
