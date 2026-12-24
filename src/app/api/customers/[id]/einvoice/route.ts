import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { profileSchema } from "@/lib/einvoice/parties";
import { saveCustomerEinvoiceDetails } from "@/lib/services/einvoices";

const body = z.object({
  taxId: z.preprocess((v) => (v == null ? "" : String(v).trim().toUpperCase()), z.string().max(20).regex(/^[A-Z0-9]*$/, "Letters and digits only")),
  einvoiceProfile: profileSchema,
});

/** The buyer's details for an individual e-Invoice: their TIN and the ID, address and contact they gave. */
export const PUT = route({ permission: "accounting.manage", body }, async ({ params, body, user }) => {
  await saveCustomerEinvoiceDetails(user.id, zUuid.parse(params.id), body.taxId, body.einvoiceProfile);
  return { ok: true, message: body.taxId ? "Saved. Orders from this customer can now have individual e-Invoices." : "Saved." };
});
