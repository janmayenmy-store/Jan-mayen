import { z } from "zod";
import { route, zDate, zMoney, zUuid } from "@/lib/api";
import { db } from "@/lib/db";
import { toSen } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";
import { consumeDraft } from "@/lib/services/drafts";
import { createVoucher } from "@/lib/services/vouchers";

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

/**
 * Records an expense and posts it (Dr expense account / Cr bank, cash, payables or accruals), or holds it for approval
 * at or above the threshold. Paying an expense of the petty-cash limit or more needs a payment voucher instead: it is
 * saved as a draft voucher, to be approved before the money is paid.
 */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const { draftId, ...expense } = body;
  const totalSen = toSen(expense.amount) + toSen(expense.taxAmount ?? 0);
  const { pettyCashLimit } = await getSettings("approvals");
  if (expense.paymentMethod !== "unpaid" && totalSen >= toSen(pettyCashLimit)) {
    const v = await db().transaction(async (tx) => {
      if (draftId) await consumeDraft(tx, user, "expense", draftId);
      return createVoucher(
        user,
        "expense",
        {
          plannedDate: expense.expenseDate,
          categoryId: expense.categoryId,
          payee: expense.payee?.trim() || expense.description,
          description: expense.description,
          amount: expense.amount,
          taxAmount: expense.taxAmount ?? 0,
          paymentMethod: expense.paymentMethod,
          bankAccountId: expense.bankAccountId,
          supplierId: expense.supplierId,
          campaignId: expense.campaignId,
          invoiceRef: expense.reference || null,
        },
        { tx },
      );
    });
    return {
      pending: true,
      id: v.id,
      message: `From RM ${pettyCashLimit.toFixed(2)}, paying an expense needs a payment voucher. ${v.voucherNo} is saved as a draft: attach the bill or receipt and submit it for approval.`,
      redirect: `/accounting/vouchers/${v.id}?from=expense`,
    };
  }
  return submitResponse(await submitForPosting("expense", { ...expense, taxAmount: expense.taxAmount ?? 0 }, user, { draft: draftId ? { kind: "expense", id: draftId } : null }));
});
