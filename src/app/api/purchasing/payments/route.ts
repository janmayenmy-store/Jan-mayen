import { route } from "@/lib/api";
import { createSupplierPayment } from "@/lib/services/purchasing";
import { SUPPLIER_PAYMENT_SCHEMA } from "@/lib/services/purchasing-schemas";

export const POST = route({ permission: "accounting.manage", body: SUPPLIER_PAYMENT_SCHEMA }, async ({ body, user }) => {
  const p = await createSupplierPayment(user.id, body);
  return { id: p.id, message: `${p.paymentNo} recorded.` };
});
