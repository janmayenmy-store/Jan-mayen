import { route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { createAdjustment } from "@/lib/services/inventory-ops";
import { ADJUSTMENT_SCHEMA } from "@/lib/services/inventory-schemas";

export const POST = route({ permission: "inventory.manage", body: ADJUSTMENT_SCHEMA }, async ({ body, user, client }) => {
  const adj = await createAdjustment(user.id, body);
  await audit({ userId: user.id, action: "inventory.adjustment.create", entityType: "stock_adjustment", entityId: adj.id, summary: `${adj.adjustmentNo} (${body.reason}, ${body.lines.length} lines)`, ...client });
  return { id: adj.id, message: `${adj.adjustmentNo} saved as a draft.` };
});
