import { z } from "zod";
import { route, zDate, zMoney, zUuid } from "@/lib/api";
import { createExpense } from "@/lib/services/accounting";

const optUuid = z.union([zUuid, z.literal(""), z.null()]).optional().transform((v) => v || null);

const body = z.object({
  expenseDate: zDate,
  categoryId: zUuid,
  payee: z.string().trim().max(120).nullable().optional(),
  description: z.string().trim().min(2, "Describe the expense").max(300),
  amount: zMoney,
  taxAmount: zMoney.nullable().optional(),
  paymentMethod: z.enum(["bank", "cash", "card", "unpaid"]),
  bankAccountId: optUuid,
  supplierId: optUuid,
  campaignId: optUuid,
  reference: z.string().trim().max(120).nullable().optional(),
});

/** Records an expense and posts it: Dr expense account / Cr bank, cash, payables or accruals. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const exp = await createExpense(user.id, { ...body, taxAmount: body.taxAmount ?? 0 });
  return { id: exp.id, message: `Recorded ${exp.expenseNo}.` };
});
