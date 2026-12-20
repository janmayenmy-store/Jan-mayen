import { route, zUuid } from "@/lib/api";
import { formatMYR } from "@/lib/money";
import { PURCHASE_RETURN_ACTION_SCHEMA } from "@/lib/services/purchasing-schemas";
import { cancelPurchaseReturn, postPurchaseReturn } from "@/lib/services/supplier-credits";

export const POST = route({ permission: "purchasing.manage", body: PURCHASE_RETURN_ACTION_SCHEMA }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "cancel") {
    await cancelPurchaseReturn(id, user.id);
    return { ok: true, message: "Return cancelled." };
  }
  const r = await postPurchaseReturn(id, user.id, { costOnly: body.action === "post_cost_only" });
  return {
    ok: true,
    message: `Posted: ${formatMYR(r.inventory)} out of inventory at average cost, ${formatMYR(r.supplierPrice)} to be credited by the supplier${r.costOnly ? " (cost only — remove the units in Shopify)" : ""}.`,
  };
});
