import { route } from "@/lib/api";
import { PURCHASE_RETURN_SCHEMA } from "@/lib/services/purchasing-schemas";
import { createPurchaseReturn } from "@/lib/services/supplier-credits";

/** Creates a draft return to supplier from a posted goods receipt. Nothing moves until it is posted. */
export const POST = route({ permission: "purchasing.manage", body: PURCHASE_RETURN_SCHEMA }, async ({ body, user }) => {
  const r = await createPurchaseReturn(user.id, body);
  return { id: r.id, message: `${r.returnNo} saved as a draft` };
});
