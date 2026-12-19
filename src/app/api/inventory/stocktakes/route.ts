import { and, isNull, or, sql } from "drizzle-orm";
import { badRequest, route } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { likeTerm } from "@/lib/page";
import { createStocktake } from "@/lib/services/inventory-ops";
import { STOCKTAKE_SCHEMA } from "@/lib/services/inventory-schemas";

export const POST = route({ permission: "inventory.manage", body: STOCKTAKE_SCHEMA }, async ({ body, user, client }) => {
  let productIds: string[] | undefined;
  if (body.productQuery) {
    const t = likeTerm(body.productQuery);
    const rows = await db()
      .select({ id: schema.products.id })
      .from(schema.products)
      .where(
        and(
          isNull(schema.products.deletedAt),
          or(sql`${schema.products.title} ILIKE ${t}`, sql`${schema.products.productType} ILIKE ${t}`, sql`${schema.products.collectionName} ILIKE ${t}`, sql`${schema.products.vendor} ILIKE ${t}`),
        ),
      );
    if (!rows.length) throw badRequest(`No products match "${body.productQuery}"`);
    productIds = rows.map((r) => r.id);
  }
  const st = await createStocktake(user.id, { warehouseId: body.warehouseId, note: body.note, productIds });
  await audit({ userId: user.id, action: "inventory.stocktake.create", entityType: "stocktake", entityId: st.id, summary: `${st.stocktakeNo}${body.productQuery ? ` (products matching "${body.productQuery}")` : ""}`, ...client });
  return { id: st.id, message: `${st.stocktakeNo} opened for counting.` };
});
