import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";
import { approveVoucher, cancelVoucher, markVoucherPaid, rejectVoucher, submitVoucher, updateVoucher, voidTarget } from "@/lib/services/vouchers";

const reason = z.string().trim().min(3, "Give a reason").max(500);
const action = z.discriminatedUnion("action", [
  z.object({ action: z.literal("submit") }),
  z.object({ action: z.literal("approve"), note: z.string().trim().max(500).nullish() }),
  z.object({ action: z.literal("reject"), reason }),
  z.object({ action: z.literal("cancel"), reason }),
  z.object({ action: z.literal("pay"), paidDate: z.string(), bankReference: z.string().nullish() }),
  z.object({ action: z.literal("void"), reason }),
]);

/** Changes a draft or rejected voucher (the preparer only). */
export const PUT = route({ permission: "accounting.manage", body: z.looseObject({}) }, async ({ params, body, user }) => {
  const v = await updateVoucher(user, zUuid.parse(params.id), body);
  return { id: v.id, message: `${v.voucherNo} saved.`, redirect: `/accounting/vouchers/${v.id}` };
});

/** Moves a voucher along: submit, approve, reject, cancel, mark paid, or void a paid one. */
export const POST = route({ permission: "accounting.manage", body: action }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  switch (body.action) {
    case "submit":
      return submitVoucher(user, id);
    case "approve":
      return approveVoucher(user, id, body.note);
    case "reject":
      return rejectVoucher(user, id, body.reason);
    case "cancel":
      return cancelVoucher(user, id, body.reason);
    case "pay":
      return markVoucherPaid(user, id, { paidDate: body.paidDate, bankReference: body.bankReference?.trim() || null });
    case "void": {
      // Voiding reverses the posted payment, under the same approval rules as any void; the voucher follows its entry.
      const t = await voidTarget(id);
      const r = submitResponse(await submitForPosting(t.type, { id: t.id, reason: body.reason }, user));
      return "pending" in r ? r : { message: `${t.voucher.voucherNo} voided: ${r.message}`, redirect: `/accounting/vouchers/${id}` };
    }
  }
});
