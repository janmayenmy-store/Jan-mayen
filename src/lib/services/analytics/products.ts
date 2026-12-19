/**
 * Product & collection intelligence: performance, profitability, sell-through, return rates,
 * discount dependency and rule-based recommendations.
 *
 * Recommendations are deterministic rules over the figures shown next to them (no prediction):
 * - Reorder: sell-through ≥ 50% in the period and stock covers fewer days than the lead time.
 * - Clear dead stock: stock on hand and no sale for the dead-stock window (Settings → Inventory).
 * - Investigate returns: return rate ≥ 20% with at least 5 units sold.
 * - Reduce discounting: discounts ≥ 30% of gross sales.
 * - Review price/cost: gross margin below 40% with known cost.
 * - Add cost: units sold without a recorded cost (profit for the product is understated as unknown).
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { localDate, periodBounds, periodLength, type Period } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { salesBreakdown, type BreakdownRow } from "./sales";

export type ProductInsight = BreakdownRow & {
  productId: string;
  onHand: number;
  sellThrough: number | null;
  returnRate: number | null;
  daysOfCover: number | null;
  ageDays: number | null;
  lastSoldAt: string | null;
  unitsMissingCost: number;
  recommendations: string[];
};

export async function productInsights(p: Period, limit = 200): Promise<ProductInsight[]> {
  const s = await getSettings("inventory");
  const { from, to } = periodBounds(p);
  const days = periodLength(p);
  const perf = await salesBreakdown(p, "product", { limit: 500 });
  const perfById = new Map(perf.filter((r) => r.key).map((r) => [r.key!, r]));
  const meta = (
    await db().execute(sql`
      SELECT p.id, p.title, COALESCE(p.created_at_source, p.created_at) AS created_at,
             COALESCE((SELECT SUM(sl.on_hand) FROM stock_levels sl JOIN variants v ON v.id = sl.variant_id WHERE v.product_id = p.id AND v.deleted_at IS NULL), 0)::int AS on_hand,
             COALESCE((SELECT MAX(v.lead_time_days) FROM variants v WHERE v.product_id = p.id), ${s.defaultLeadTimeDays})::int AS lead_time,
             (SELECT MAX(o.processed_at) FROM order_lines l JOIN orders o ON o.id = l.order_id WHERE l.product_id = p.id AND NOT o.is_excluded AND o.cancelled_at IS NULL) AS last_sold_at,
             (SELECT COALESCE(SUM(l.quantity), 0) FROM order_lines l JOIN orders o ON o.id = l.order_id
               WHERE l.product_id = p.id AND l.cost_source = 'missing' AND o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded)::int AS units_missing_cost
      FROM products p WHERE p.deleted_at IS NULL
    `)
  ).rows as { id: string; title: string; created_at: string; on_hand: number; lead_time: number; last_sold_at: string | null; units_missing_cost: number }[];
  const deadSince = Date.now() - s.deadStockDays * 86_400_000;
  const out: ProductInsight[] = meta.map((m) => {
    const r: BreakdownRow =
      perfById.get(m.id) ??
      ({ key: m.id, label: m.title, orders: 0, units: 0, grossSales: 0, discounts: 0, netSales: 0, cogs: 0, grossProfit: 0, grossMargin: null, unitsReturned: 0, returns: 0, discountRate: null } as BreakdownRow);
    const onHand = Number(m.on_hand);
    const st = r.units + onHand > 0 ? r.units / (r.units + onHand) : null;
    const rate = r.units / days;
    const cover = rate > 0 ? Math.round(onHand / rate) : null;
    const returnRate = r.units > 0 ? r.unitsReturned / r.units : null;
    const created = m.created_at ? new Date(m.created_at).getTime() : null;
    const lastSold = m.last_sold_at ? new Date(m.last_sold_at).getTime() : null;
    const recs: string[] = [];
    if (st !== null && st >= 0.5 && cover !== null && cover < Number(m.lead_time)) recs.push("Reorder: stock covers fewer days than the supplier lead time");
    if (onHand > 0 && (!lastSold || lastSold < deadSince) && (!created || created < deadSince)) recs.push(`Clear dead stock: no sale in ${s.deadStockDays} days`);
    if (returnRate !== null && returnRate >= 0.2 && r.units >= 5) recs.push("Investigate returns: return rate is 20% or higher");
    if (r.discountRate !== null && r.discountRate >= 0.3) recs.push("Reduce discounting: discounts are 30% or more of gross sales");
    if (Number(m.units_missing_cost) > 0) recs.push("Add unit cost: some units sold have no recorded cost");
    else if (r.grossMargin !== null && r.netSales > 0 && r.grossMargin < 0.4) recs.push("Review price or cost: gross margin is below 40%");
    return {
      ...r,
      label: m.title,
      productId: m.id,
      onHand,
      sellThrough: st,
      returnRate,
      daysOfCover: cover,
      ageDays: created ? Math.floor((Date.now() - created) / 86_400_000) : null,
      lastSoldAt: lastSold ? localDate(new Date(lastSold)) : null,
      unitsMissingCost: Number(m.units_missing_cost),
      recommendations: recs,
    };
  });
  out.sort((a, b) => b.netSales - a.netSales || b.onHand - a.onHand);
  return out.slice(0, limit);
}

/** Best and slowest sellers for the period (slowest = in stock, fewest units sold). */
export async function bestAndSlowSellers(p: Period, n = 5) {
  const all = await productInsights(p, 1000);
  const best = all.filter((r) => r.units > 0).sort((a, b) => b.netSales - a.netSales).slice(0, n);
  const slow = all
    .filter((r) => r.onHand > 0)
    .sort((a, b) => a.units - b.units || b.onHand - a.onHand)
    .slice(0, n);
  return { best, slow };
}
