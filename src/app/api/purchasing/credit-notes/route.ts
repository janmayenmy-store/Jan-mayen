import { route } from "@/lib/api";
import { PurchasingError } from "@/lib/services/purchasing";
import { SUPPLIER_CREDIT_NOTE_SCHEMA } from "@/lib/services/purchasing-schemas";
import { createSupplierCreditNote, postSupplierCreditNote } from "@/lib/services/supplier-credits";

/** Records a supplier credit note, and posts it straight away when asked to. */
export const POST = route({ permission: "accounting.manage", body: SUPPLIER_CREDIT_NOTE_SCHEMA }, async ({ body, user }) => {
  const { post, ...input } = body;
  const cn = await createSupplierCreditNote(user.id, input);
  if (!post) return { id: cn.id, message: `${cn.creditNo} saved as a draft` };
  try {
    const r = await postSupplierCreditNote(cn.id, user.id);
    return { id: cn.id, message: `${cn.creditNo} posted${Number(r.appliedMyr) > 0 ? `; RM ${r.appliedMyr} used on its invoice` : ""}` };
  } catch (err) {
    // The draft is kept so the problem can be fixed and posted from the credit note's page.
    if (err instanceof Error) throw new PurchasingError(`${cn.creditNo} was saved as a draft but not posted: ${err.message}`);
    throw err;
  }
});
