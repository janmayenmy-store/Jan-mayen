import { and, asc, eq, ilike, isNull, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { likeTerm } from "@/lib/page";
import { periodBounds, type Period } from "@/lib/dates";

export type ProductFilters = { q?: string; status?: string; collection?: string };

export async function listProducts(f: ProductFilters, opts: { limit: number; offset: number }) {
  const p = schema.products;
  const w: SQL[] = [isNull(p.deletedAt)];
  if (f.q?.trim()) {
    const t = likeTerm(f.q.trim());
    w.push(or(ilike(p.title, t), ilike(p.handle, t), sql`EXISTS (SELECT 1 FROM variants v WHERE v.product_id = ${p.id} AND (v.sku ILIKE ${t} OR v.barcode = ${f.q.trim()}))`)!);
  }
  if (f.status) w.push(eq(p.status, f.status.toUpperCase()));
  if (f.collection) w.push(eq(p.collectionName, f.collection));
  const where = and(...w);
  const rows = await db()
    .select({
      id: p.id,
      title: p.title,
      status: p.status,
      imageUrl: p.imageUrl,
      collectionName: p.collectionName,
      category: p.category,
      season: p.season,
      variants: sql<number>`(SELECT count(*)::int FROM variants v WHERE v.product_id = products.id AND v.deleted_at IS NULL)`,
      minPrice: sql<string | null>`(SELECT min(v.price) FROM variants v WHERE v.product_id = products.id AND v.deleted_at IS NULL)`,
      maxPrice: sql<string | null>`(SELECT max(v.price) FROM variants v WHERE v.product_id = products.id AND v.deleted_at IS NULL)`,
      onHand: sql<number>`COALESCE((SELECT sum(sl.on_hand) FROM stock_levels sl JOIN variants v ON v.id = sl.variant_id WHERE v.product_id = products.id AND v.deleted_at IS NULL), 0)::int`,
      available: sql<number>`COALESCE((SELECT sum(sl.available) FROM stock_levels sl JOIN variants v ON v.id = sl.variant_id WHERE v.product_id = products.id AND v.deleted_at IS NULL), 0)::int`,
      missingCost: sql<number>`(SELECT count(*)::int FROM variants v WHERE v.product_id = products.id AND v.deleted_at IS NULL AND v.avg_cost IS NULL AND v.shopify_unit_cost IS NULL)`,
    })
    .from(p)
    .where(where)
    .orderBy(asc(p.title))
    .limit(opts.limit)
    .offset(opts.offset);
  const [{ total }] = await db().select({ total: sql<number>`count(*)::int` }).from(p).where(where);
  return { rows, total };
}

export async function collectionNames() {
  const rows = await db().selectDistinct({ name: schema.products.collectionName }).from(schema.products).where(sql`${schema.products.collectionName} IS NOT NULL AND ${schema.products.deletedAt} IS NULL`).orderBy(asc(schema.products.collectionName));
  return rows.map((r) => r.name!).filter(Boolean);
}

/** Per-variant sales of one product in a period (same definitions as the Sales page). */
export async function productVariantSales(productId: string, p: Period) {
  const { from, to } = periodBounds(p);
  const rows = (
    await db().execute(sql`
      WITH sold AS (
        SELECT l.variant_id, SUM(l.quantity)::int AS units, SUM(l.net_amount) AS net, SUM(l.cogs_amount) AS cogs
        FROM order_lines l JOIN orders o ON o.id = l.order_id
        WHERE l.product_id = ${productId} AND NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to}
        GROUP BY l.variant_id
      ), returned AS (
        SELECT l.variant_id, SUM(rl.quantity)::int AS units, SUM(rl.subtotal) AS amount
        FROM order_refund_lines rl JOIN order_refunds r ON r.id = rl.refund_id JOIN order_lines l ON l.id = rl.order_line_id JOIN orders o ON o.id = r.order_id
        WHERE l.product_id = ${productId} AND NOT o.is_excluded AND r.refunded_at >= ${from} AND r.refunded_at < ${to}
        GROUP BY l.variant_id
      )
      SELECT COALESCE(s.variant_id, r.variant_id) AS variant_id, COALESCE(s.units, 0) AS units, COALESCE(s.net, 0) AS net, COALESCE(s.cogs, 0) AS cogs,
             COALESCE(r.units, 0) AS units_returned, COALESCE(r.amount, 0) AS returns
      FROM sold s FULL JOIN returned r ON r.variant_id = s.variant_id`)
  ).rows as Record<string, string | number | null>[];
  return new Map(
    rows.map((r) => [String(r.variant_id), { units: Number(r.units), net: Number(r.net) - Number(r.returns), cogs: Number(r.cogs), unitsReturned: Number(r.units_returned) }]),
  );
}
