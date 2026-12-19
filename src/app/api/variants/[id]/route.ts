import { z } from "zod";
import { eq } from "drizzle-orm";
import { route, notFound, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";

const int = z.number().int().min(0).max(1_000_000).nullable().optional();

/** ERP-owned variant fields only (planning and sourcing). Shopify-owned fields are changed in Shopify. */
export const PATCH = route(
  {
    permission: "products.manage",
    body: z.object({ reorderPoint: int, reorderQty: int, leadTimeDays: int, preferredSupplierId: z.string().uuid().nullable().optional(), status: z.enum(["active", "discontinued"]).optional() }),
  },
  async ({ params, body, user, client }) => {
    const id = zUuid.parse(params.id);
    const [before] = await db()
      .select({ reorderPoint: schema.variants.reorderPoint, reorderQty: schema.variants.reorderQty, leadTimeDays: schema.variants.leadTimeDays, preferredSupplierId: schema.variants.preferredSupplierId, status: schema.variants.status })
      .from(schema.variants)
      .where(eq(schema.variants.id, id));
    if (!before) throw notFound("Variant");
    const patch = Object.fromEntries(Object.entries(body).filter(([, v]) => v !== undefined));
    await db().update(schema.variants).set({ ...patch, updatedAt: new Date() }).where(eq(schema.variants.id, id));
    await audit({ userId: user.id, action: "variant.update", entityType: "variant", entityId: id, before, after: patch, ...client });
    return { ok: true, message: "Saved." };
  },
);
