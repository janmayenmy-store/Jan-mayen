import { route } from "@/lib/api";
import { SUPPLIER_PAYMENT_SCHEMA } from "@/lib/services/purchasing-schemas";
import { createVoucher } from "@/lib/services/vouchers";

/**
 * A supplier payment starts as a payment voucher: it is approved, paid at the bank and only then posted. The payment
 * date given here is the planned date; the bank reference is entered when it is marked paid.
 */
export const POST = route({ permission: "accounting.manage", body: SUPPLIER_PAYMENT_SCHEMA }, async ({ body, user }) => {
  const { paymentDate, reference, note, ...rest } = body;
  const v = await createVoucher(user, "supplier", { ...rest, plannedDate: paymentDate, note: [note, reference].filter(Boolean).join(" · ") || null });
  return { pending: true, id: v.id, message: `${v.voucherNo} saved as a draft. Attach the supporting documents, then submit it for approval.`, redirect: `/accounting/vouchers/${v.id}` };
});
