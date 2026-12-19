import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { postSupplierInvoice, voidSupplierInvoice } from "@/lib/services/purchasing";

const action = z.discriminatedUnion("action", [z.object({ action: z.literal("post") }), z.object({ action: z.literal("void"), reason: z.string().trim().min(3, "Give a reason").max(300) })]);

export const POST = route({ permission: "accounting.manage", body: action }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "post") {
    await postSupplierInvoice(id, user.id);
    return { ok: true, message: "Posted to accounts payable." };
  }
  await voidSupplierInvoice(id, user.id, body.reason);
  return { ok: true, message: "Invoice voided." };
});
