import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { formatMYR } from "@/lib/money";
import { cancelStocktake, postStocktake, saveCounts } from "@/lib/services/inventory-ops";

export const PUT = route(
  { permission: "inventory.manage", body: z.object({ counts: z.array(z.object({ lineId: z.string().uuid(), countedQty: z.number().int().min(0).nullable() })).max(20_000) }) },
  async ({ params, body }) => {
    await saveCounts(zUuid.parse(params.id), body.counts);
    return { ok: true, message: `${body.counts.length} count${body.counts.length === 1 ? "" : "s"} saved.` };
  },
);

export const POST = route({ permission: "inventory.manage", body: z.object({ action: z.enum(["post", "cancel"]) }) }, async ({ params, body, user, client }) => {
  const id = zUuid.parse(params.id);
  if (body.action === "cancel") {
    const st = await cancelStocktake(id);
    await audit({ userId: user.id, action: "inventory.stocktake.cancel", entityType: "stocktake", entityId: id, summary: st.stocktakeNo, ...client });
    return { ok: true, message: "Stocktake cancelled. No stock was changed." };
  }
  const r = await postStocktake(id, user.id);
  await audit({ userId: user.id, action: "inventory.stocktake.post", entityType: "stocktake", entityId: id, summary: `${r.stocktakeNo}: ${r.adjusted} lines adjusted, variance ${formatMYR(r.varianceValueSen / 100)}`, ...client });
  return { ok: true, message: r.adjusted ? `Posted: ${r.adjusted} variant${r.adjusted === 1 ? "" : "s"} adjusted, variance ${formatMYR(r.varianceValueSen / 100)} at cost.` : "Posted: every count matched the system." };
});
