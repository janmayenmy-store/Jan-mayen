import { z } from "zod";
import { eq } from "drizzle-orm";
import { route, notFound, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";

/** ERP-owned product fields only. Titles, prices, descriptions and images are managed in Shopify. */
export const PATCH = route(
  {
    permission: "products.manage",
    body: z.object({ collectionName: z.string().trim().max(120).nullable().optional(), season: z.string().trim().max(60).nullable().optional(), defaultSupplierId: z.string().uuid().nullable().optional() }),
  },
  async ({ params, body, user, client }) => {
    const id = zUuid.parse(params.id);
    const [before] = await db()
      .select({ collectionName: schema.products.collectionName, season: schema.products.season, defaultSupplierId: schema.products.defaultSupplierId })
      .from(schema.products)
      .where(eq(schema.products.id, id));
    if (!before) throw notFound("Product");
    const patch = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
    await db().update(schema.products).set({ ...patch, updatedAt: new Date() }).where(eq(schema.products.id, id));
    await audit({ userId: user.id, action: "product.update", entityType: "product", entityId: id, before, after: patch, ...client });
    return { ok: true, message: "Saved." };
  },
);
