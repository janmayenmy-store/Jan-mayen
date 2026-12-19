import { route } from "@/lib/api";
import { createSupplierInvoice } from "@/lib/services/purchasing";
import { SUPPLIER_INVOICE_SCHEMA } from "@/lib/services/purchasing-schemas";

export const POST = route({ permission: "accounting.manage", body: SUPPLIER_INVOICE_SCHEMA }, async ({ body, user }) => {
  const inv = await createSupplierInvoice(user.id, body);
  return { id: inv.id, message: `${inv.internalNo} saved as a draft.` };
});
