import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { setWarehouseActive, updateWarehouse } from "@/lib/services/warehouses";

export const PATCH = route({ permission: "inventory.warehouses" }, async ({ params, req, user, client }) => {
  await updateWarehouse(user.id, zUuid.parse(params.id), await req.json(), client);
  return { ok: true, message: "Saved." };
});

export const POST = route({ permission: "inventory.warehouses", body: z.object({ action: z.enum(["activate", "deactivate"]) }) }, async ({ params, body, user, client }) => {
  await setWarehouseActive(user.id, zUuid.parse(params.id), body.action === "activate", client);
  return { ok: true, message: body.action === "activate" ? "Warehouse reactivated." : "Warehouse deactivated." };
});
