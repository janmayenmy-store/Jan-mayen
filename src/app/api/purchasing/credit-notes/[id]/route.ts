import { route, zUuid } from "@/lib/api";
import { SUPPLIER_CREDIT_ACTION_SCHEMA } from "@/lib/services/purchasing-schemas";
import { applySupplierCredit, postSupplierCreditNote, refundSupplierCredit, voidSupplierCreditNote } from "@/lib/services/supplier-credits";

export const POST = route({ permission: "accounting.manage", body: SUPPLIER_CREDIT_ACTION_SCHEMA }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  switch (body.action) {
    case "post": {
      const r = await postSupplierCreditNote(id, user.id);
      return { ok: true, message: `Posted to accounts payable${Number(r.appliedMyr) > 0 ? `; RM ${r.appliedMyr} used on its invoice` : ""}.` };
    }
    case "void":
      await voidSupplierCreditNote(id, user.id, body.reason);
      return { ok: true, message: "Credit note voided." };
    case "apply": {
      const r = await applySupplierCredit(user.id, id, body.allocations);
      return { ok: true, message: `RM ${r.applied} used; RM ${r.remaining} left.` };
    }
    case "refund": {
      const r = await refundSupplierCredit(user.id, id, body);
      return { ok: true, message: `Refund of RM ${r.refunded} recorded; RM ${r.remaining} left.` };
    }
  }
});
