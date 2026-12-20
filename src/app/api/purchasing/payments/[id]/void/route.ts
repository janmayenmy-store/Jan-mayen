import { route, zUuid } from "@/lib/api";
import { voidSupplierPayment } from "@/lib/services/purchasing";
import { PAYMENT_VOID_SCHEMA } from "@/lib/services/purchasing-schemas";

/** Voids a payment recorded in error: reverses its entry and reopens the invoices it paid. */
export const POST = route({ permission: "accounting.manage", body: PAYMENT_VOID_SCHEMA }, async ({ params, body, user }) => {
  const r = await voidSupplierPayment(user.id, zUuid.parse(params.id), body.reason);
  return { ok: true, message: `${r.paymentNo} voided${r.invoicesReopened ? `; ${r.invoicesReopened} invoice(s) open again` : ""}.` };
});
