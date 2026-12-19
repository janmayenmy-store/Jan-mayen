import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { deleteAdjustment, postAdjustment } from "@/lib/services/inventory-ops";

export const POST = route({ permission: "inventory.manage", body: z.object({ action: z.enum(["post", "delete"]) }) }, async ({ params, body, user, client }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "delete") {
    const adj = await deleteAdjustment(id);
    await audit({ userId: user.id, action: "inventory.adjustment.delete", entityType: "stock_adjustment", entityId: id, summary: adj.adjustmentNo, ...client });
    return { ok: true, message: "Draft deleted.", redirect: "/inventory/adjustments" };
  }
  const adj = await postAdjustment(id, user.id);
  await audit({ userId: user.id, action: "inventory.adjustment.post", entityType: "stock_adjustment", entityId: id, summary: adj.adjustmentNo, ...client });
  return { ok: true, message: "Posted. Stock and the ledger are updated." };
});
