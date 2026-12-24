import { route, zUuid } from "@/lib/api";
import { updateExpenseCategory } from "@/lib/services/expense-categories";

export const PATCH = route({ permission: "accounting.manage" }, async ({ params, req, user }) => {
  const row = await updateExpenseCategory(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: row.isActive ? "Saved." : "Category deactivated. It no longer appears on the expense and claim forms." };
});
