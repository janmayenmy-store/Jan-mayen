import { z } from "zod";
import { sql } from "drizzle-orm";
import { route } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { likeTerm } from "@/lib/page";

/** Typeahead for document lines: matches product title, variant title, SKU, barcode, colour and size. */
export const GET = route(
  { permission: "products.view", query: z.object({ q: z.string().trim().min(1).max(100), warehouseId: z.string().uuid().optional() }) },
  async ({ user, query }) => {
    const terms = query.q.split(/\s+/).filter(Boolean).slice(0, 5);
    const conds = terms.map(
      (t) => sql`(p.title ILIKE ${likeTerm(t)} OR v.title ILIKE ${likeTerm(t)} OR v.sku ILIKE ${likeTerm(t)} OR v.barcode = ${t} OR v.color ILIKE ${likeTerm(t)} OR v.size ILIKE ${likeTerm(t)})`,
    );
    const rows = (
      await db().execute(sql`
        SELECT v.id, p.title AS product, v.title AS variant, v.sku, v.price, COALESCE(v.avg_cost, v.shopify_unit_cost) AS cost,
               COALESCE((SELECT SUM(sl.on_hand) FROM stock_levels sl WHERE sl.variant_id = v.id ${query.warehouseId ? sql`AND sl.warehouse_id = ${query.warehouseId}` : sql``}), 0)::int AS on_hand
        FROM variants v JOIN products p ON p.id = v.product_id
        WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND ${sql.join(conds, sql` AND `)}
        ORDER BY p.title, v.position LIMIT 25`)
    ).rows as Record<string, string | number | null>[];
    const showCost = can(user.role, "inventory.valuation") || can(user.role, "purchasing.view");
    return {
      variants: rows.map((r) => ({
        id: r.id,
        label: r.variant && r.variant !== "Default Title" ? `${r.product} — ${r.variant}` : r.product,
        sku: r.sku,
        cost: showCost && r.cost !== null ? Number(r.cost) : null,
        price: Number(r.price),
        onHand: Number(r.on_hand),
      })),
    };
  },
);
