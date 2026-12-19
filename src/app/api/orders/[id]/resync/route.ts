import { eq } from "drizzle-orm";
import { route, notFound, badRequest, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { syncOrderById } from "@/lib/integrations/shopify/sync";

/** Re-reads one order from Shopify (status, refunds, fulfilments) and re-posts any ledger difference. */
export const POST = route({ permission: "orders.manage" }, async ({ params, user, client }) => {
  const id = zUuid.parse(params.id);
  const [o] = await db().select({ shopifyId: schema.orders.shopifyId, orderNumber: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, id));
  if (!o) throw notFound("Order");
  if (!o.shopifyId) throw badRequest("This order did not come from Shopify");
  const res = await syncOrderById(o.shopifyId);
  await audit({ userId: user.id, action: "order.resync", entityType: "order", entityId: id, summary: o.orderNumber, after: res ? { warnings: res.warnings, postingError: res.postingError } : { deletedInShopify: true }, ...client });
  return { ok: true, message: res ? (res.postingError ? `Re-synced, but posting failed: ${res.postingError}` : "Re-synced from Shopify.") : "The order no longer exists in Shopify and is now excluded from reporting." };
});
