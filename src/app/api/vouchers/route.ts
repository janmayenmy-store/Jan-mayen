import { z } from "zod";
import { route } from "@/lib/api";
import { createVoucher } from "@/lib/services/vouchers";

const body = z.looseObject({ kind: z.enum(["supplier", "expense"]) });

/** Prepares a payment voucher as a draft: nothing is posted until it is approved, paid and marked paid. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const { kind, ...input } = body;
  const v = await createVoucher(user, kind, input);
  return { id: v.id, message: `${v.voucherNo} saved as a draft. Attach the supporting documents, then submit it for approval.`, redirect: `/accounting/vouchers/${v.id}` };
});
