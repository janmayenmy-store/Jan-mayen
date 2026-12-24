import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import {
  prepareConsolidatedInvoice,
  prepareConsolidatedRefundNote,
  prepareOrderInvoice,
  prepareRefundNote,
  prepareSelfBilledCreditNote,
  prepareSelfBilledInvoice,
} from "@/lib/services/einvoices";

const month = z.string().regex(/^\d{4}-\d{2}$/, "Choose a month");
const body = z.discriminatedUnion("type", [
  z.object({ type: z.literal("consolidated"), month }),
  z.object({ type: z.literal("consolidated_refund"), month }),
  z.object({ type: z.literal("order"), orderId: zUuid }),
  z.object({ type: z.literal("refund"), refundId: zUuid, kind: z.enum(["refund_note", "credit_note"]).default("refund_note") }),
  z.object({ type: z.literal("self_billed_invoice"), supplierInvoiceId: zUuid }),
  z.object({ type: z.literal("self_billed_credit_note"), creditNoteId: zUuid }),
]);

/**
 * Prepares an LHDN e-Invoice from the ERP's records and validates it: "ready" when it passes, otherwise a
 * draft listing what to fix. Nothing is sent to MyInvois here.
 */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const ym = (m: string) => m.split("-").map(Number) as [number, number];
  const doc =
    body.type === "consolidated"
      ? await prepareConsolidatedInvoice(user.id, ...ym(body.month))
      : body.type === "consolidated_refund"
        ? await prepareConsolidatedRefundNote(user.id, ...ym(body.month))
        : body.type === "order"
          ? await prepareOrderInvoice(user.id, body.orderId)
          : body.type === "refund"
            ? await prepareRefundNote(user.id, body.refundId, body.kind)
            : body.type === "self_billed_invoice"
              ? await prepareSelfBilledInvoice(user.id, body.supplierInvoiceId)
              : await prepareSelfBilledCreditNote(user.id, body.creditNoteId);
  return { id: doc.id, message: `Prepared ${doc.codeNumber}: ${doc.status === "ready" ? "ready to submit" : "draft, see what to fix"}.` };
});
