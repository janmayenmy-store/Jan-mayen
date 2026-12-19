import { route } from "@/lib/api";
import { createWarehouse } from "@/lib/services/warehouses";

export const POST = route({ permission: "inventory.warehouses" }, async ({ req, user, client }) => {
  const w = await createWarehouse(user.id, await req.json(), client);
  return { id: w.id, message: "Warehouse added." };
});
