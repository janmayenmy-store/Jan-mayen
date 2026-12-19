import { route } from "@/lib/api";
import { createGoodsReceipt } from "@/lib/services/purchasing";
import { GOODS_RECEIPT_SCHEMA } from "@/lib/services/purchasing-schemas";

export const POST = route({ permission: "purchasing.manage", body: GOODS_RECEIPT_SCHEMA }, async ({ body, user }) => {
  const grn = await createGoodsReceipt(user.id, body);
  return { id: grn.id, message: `${grn.grnNo} saved as a draft. Check it, then post it to update stock and cost.`, redirect: `/purchasing/receipts/${grn.id}` };
});
