import { z } from "zod";
import { route, zDate, zMoney, zUuid } from "@/lib/api";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";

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
  /** Posting a saved draft: it is removed when this posts or goes for approval. */
  draftId: zUuid.nullable().optional(),
});

/** Records an expense and posts it (Dr expense account / Cr bank, cash, payables or accruals), or holds it for approval at or above the threshold. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const { draftId, ...expense } = body;
  return submitResponse(await submitForPosting("expense", { ...expense, taxAmount: expense.taxAmount ?? 0 }, user, { draft: draftId ? { kind: "expense", id: draftId } : null }));
});
