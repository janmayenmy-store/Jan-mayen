import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";
import { voidSupplierInvoice } from "@/lib/services/purchasing";

const action = z.discriminatedUnion("action", [z.object({ action: z.literal("post") }), z.object({ action: z.literal("void"), reason: z.string().trim().min(3, "Give a reason").max(300) })]);

export const POST = route({ permission: "accounting.manage", body: action }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "post") return submitResponse(await submitForPosting("supplier_invoice", { id }, user));
  // A draft has posted nothing, so voiding it needs no approval; a posted invoice's void follows the approval rules.
  const [inv] = await db().select({ status: schema.supplierInvoices.status }).from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, id)).limit(1);
  if (inv?.status === "draft") {
    await voidSupplierInvoice(id, user.id, body.reason);
    return { ok: true, message: "Invoice voided." };
  }
  return submitResponse(await submitForPosting("supplier_invoice_void", { id, reason: body.reason }, user));
});
