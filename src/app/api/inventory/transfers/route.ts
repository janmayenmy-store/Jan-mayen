import { route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { createTransfer } from "@/lib/services/inventory-ops";
import { TRANSFER_SCHEMA } from "@/lib/services/inventory-schemas";

export const POST = route({ permission: "inventory.manage", body: TRANSFER_SCHEMA }, async ({ body, user, client }) => {
  const t = await createTransfer(user.id, body);
  await audit({ userId: user.id, action: "inventory.transfer.create", entityType: "stock_transfer", entityId: t.id, summary: `${t.transferNo} (${body.lines.length} lines)`, ...client });
  return { id: t.id, message: `${t.transferNo} saved as a draft.` };
});
