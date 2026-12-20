import { route } from "@/lib/api";
import { allocateSupplierPayment } from "@/lib/services/purchasing";
import { PAYMENT_ALLOCATE_SCHEMA } from "@/lib/services/purchasing-schemas";

/** Applies the unallocated part of a supplier payment to open invoices. Subledger only: no ledger entry. */
export const POST = route({ permission: "accounting.manage", body: PAYMENT_ALLOCATE_SCHEMA }, async ({ body, user, params }) => {
  const r = await allocateSupplierPayment(user.id, params.id, body.allocations);
  return { message: `RM ${r.allocated} of ${r.paymentNo} allocated; RM ${r.remaining} left unallocated.` };
});
