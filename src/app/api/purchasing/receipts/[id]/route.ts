import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { formatMYR } from "@/lib/money";
import { cancelGoodsReceipt, postGoodsReceipt } from "@/lib/services/purchasing";

export const POST = route({ permission: "purchasing.manage", body: z.object({ action: z.enum(["post", "post_cost_only", "cancel"]) }) }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "cancel") {
    await cancelGoodsReceipt(id, user.id);
    return { ok: true, message: "Receipt cancelled." };
  }
  const r = await postGoodsReceipt(id, user.id, { costOnly: body.action === "post_cost_only" });
  return { ok: true, message: `Posted: ${formatMYR(r.inventoryValue)} added to inventory${r.costOnly ? " (cost only — receive the units in Shopify)" : ""}.` };
});
