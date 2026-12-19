import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { cancelTransfer, receiveTransfer, shipTransfer } from "@/lib/services/inventory-ops";

const body = z.object({ action: z.enum(["ship", "receive", "cancel"]), received: z.record(z.string().uuid(), z.number().int().min(0)).optional() });
const MESSAGE = { ship: "Shipped: stock has left the sending warehouse.", receive: "Received into stock.", cancel: "Transfer cancelled." } as const;

export const POST = route({ permission: "inventory.manage", body }, async ({ params, body, user, client }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "ship") await shipTransfer(id, user.id);
  else if (body.action === "receive") await receiveTransfer(id, user.id, body.received);
  else await cancelTransfer(id);
  await audit({ userId: user.id, action: `inventory.transfer.${body.action}`, entityType: "stock_transfer", entityId: id, summary: body.action, after: body.received, ...client });
  return { ok: true, message: MESSAGE[body.action] };
});
