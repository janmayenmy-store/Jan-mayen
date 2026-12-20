import { route, zUuid } from "@/lib/api";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";
import { PAYMENT_VOID_SCHEMA } from "@/lib/services/purchasing-schemas";

/** Voids a payment recorded in error: reverses its entry and reopens the invoices it paid. */
export const POST = route({ permission: "accounting.manage", body: PAYMENT_VOID_SCHEMA }, async ({ params, body, user }) => {
  return submitResponse(await submitForPosting("supplier_payment_void", { id: zUuid.parse(params.id), reason: body.reason }, user));
});
