import { route } from "@/lib/api";
import { createPurchaseOrder } from "@/lib/services/purchasing";
import { PURCHASE_ORDER_SCHEMA } from "@/lib/services/purchasing-schemas";

export const POST = route({ permission: "purchasing.manage", body: PURCHASE_ORDER_SCHEMA }, async ({ body, user }) => {
  const po = await createPurchaseOrder(user.id, body);
  return { id: po.id, message: `${po.poNo} saved as a draft.` };
});
