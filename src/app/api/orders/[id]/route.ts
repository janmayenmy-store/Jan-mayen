import { z } from "zod";
import { eq } from "drizzle-orm";
import { route, notFound, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";

/** ERP-only order fields. Shopify order data is never changed from the ERP. */
export const PATCH = route(
  { permission: "orders.manage", body: z.object({ shippingCost: z.number().min(0).max(100000).nullable().optional() }) },
  async ({ params, body, user, client }) => {
    const id = zUuid.parse(params.id);
    const [before] = await db().select({ shippingCost: schema.orders.shippingCost, orderNumber: schema.orders.orderNumber }).from(schema.orders).where(eq(schema.orders.id, id));
    if (!before) throw notFound("Order");
    const shippingCost = body.shippingCost === undefined ? before.shippingCost : body.shippingCost === null ? null : body.shippingCost.toFixed(2);
    await db().update(schema.orders).set({ shippingCost, updatedAt: new Date() }).where(eq(schema.orders.id, id));
    await audit({ userId: user.id, action: "order.shipping_cost", entityType: "order", entityId: id, summary: before.orderNumber, before, after: { shippingCost }, ...client });
    return { ok: true, message: "Saved." };
  },
);
