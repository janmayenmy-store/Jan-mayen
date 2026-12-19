/**
 * Customer metrics and segmentation, derived only from ERP order records (which mirror Shopify).
 *
 * Definitions (also shown in the UI and docs/DATA-DEFINITIONS.md):
 * - Counted orders: not excluded (test / unpaid cancellations) and not cancelled.
 * - Net revenue: product sales after discounts + shipping charged, excluding tax, minus refunded
 *   product value and refunded shipping (ex tax). This is the "total spent" figure used in CRM.
 * - AOV: net revenue / counted orders.
 * - CLV estimate (revenue basis): AOV × orders per year × expected customer lifespan (Settings → CRM).
 *   Orders per year uses a tenure of at least one year so a single recent order is not annualised.
 * - RFM: quintile scores (5 = best) for recency, frequency and monetary value among purchasers.
 * - Segment, first rule that matches: Inactive → At-risk → VIP → High-value → New → Returning →
 *   One-time; customers with no counted order are "No purchase". The top-percentage parts of the VIP
 *   and High-value rules apply once there are at least 20 purchasing customers.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { getSettings } from "@/lib/settings";
import { logger } from "@/lib/logger";

/** Top-percentage rules need a meaningful base: with only a handful of buyers everyone would be "top 5%". */
export const MIN_PURCHASERS_FOR_PERCENTILES = 20;

export const SEGMENTS = ["VIP", "High-value", "Returning", "New", "One-time", "At-risk", "Inactive", "No purchase"] as const;
export type Segment = (typeof SEGMENTS)[number];

export const SEGMENT_RULES: Record<Segment, string> = {
  Inactive: "Last order more than the inactive threshold ago",
  "At-risk": "Last order more than the at-risk threshold ago (but not inactive)",
  VIP: "Net revenue at or above the VIP minimum, or in the top VIP percentage of customers (percentage rule from 20 purchasers)",
  "High-value": "In the top high-value percentage of customers by net revenue (from 20 purchasers)",
  New: "First and only order within the new-customer window",
  Returning: "Two or more orders",
  "One-time": "One order, placed before the new-customer window",
  "No purchase": "Customer record without a counted order",
};

export async function refreshCustomerMetrics() {
  const s = await getSettings("crm");
  const started = Date.now();
  const res = await db().execute(sql`
    WITH refunds AS (
      SELECT r.order_id, SUM(r.returns_amount + r.shipping_refunded) AS refunded
      FROM order_refunds r GROUP BY r.order_id
    ),
    counted AS (
      SELECT o.id, o.customer_id, o.processed_at,
             (o.net_sales + o.shipping_income - COALESCE(rf.refunded, 0)) AS net_revenue
      FROM orders o
      LEFT JOIN refunds rf ON rf.order_id = o.id
      WHERE o.customer_id IS NOT NULL AND NOT o.is_excluded AND o.cancelled_at IS NULL
    ),
    agg AS (
      SELECT customer_id,
             MIN(processed_at) AS first_order_at,
             MAX(processed_at) AS last_order_at,
             COUNT(*)::int AS orders_count,
             SUM(net_revenue) AS total_spent
      FROM counted GROUP BY customer_id
    ),
    category AS (
      SELECT DISTINCT ON (c.customer_id) c.customer_id, COALESCE(p.collection_name, p.category, p.product_type) AS preferred
      FROM counted c
      JOIN order_lines l ON l.order_id = c.id
      JOIN products p ON p.id = l.product_id
      WHERE COALESCE(p.collection_name, p.category, p.product_type) IS NOT NULL
      GROUP BY c.customer_id, COALESCE(p.collection_name, p.category, p.product_type)
      ORDER BY c.customer_id, SUM(l.current_quantity) DESC
    ),
    scored AS (
      SELECT a.*,
             NTILE(5) OVER (ORDER BY a.last_order_at ASC) AS r,
             NTILE(5) OVER (ORDER BY a.orders_count ASC) AS f,
             NTILE(5) OVER (ORDER BY a.total_spent ASC) AS m,
             PERCENT_RANK() OVER (ORDER BY a.total_spent DESC) AS spend_rank,
             COUNT(*) OVER () AS purchasers,
             GREATEST(EXTRACT(EPOCH FROM (now() - a.first_order_at)) / 31557600.0, 1.0) AS tenure_years
      FROM agg a
    ),
    final AS (
      SELECT s.customer_id,
             s.first_order_at, s.last_order_at, s.orders_count,
             ROUND(s.total_spent, 2) AS total_spent,
             ROUND(s.total_spent / NULLIF(s.orders_count, 0), 2) AS aov,
             ROUND((s.total_spent / NULLIF(s.orders_count, 0)) * (s.orders_count / s.tenure_years) * ${s.expectedLifespanYears}::numeric, 2) AS clv,
             s.r::text || s.f::text || s.m::text AS rfm,
             CASE
               WHEN s.last_order_at < now() - make_interval(days => ${s.inactiveDays}::int) THEN 'Inactive'
               WHEN s.last_order_at < now() - make_interval(days => ${s.atRiskDays}::int) THEN 'At-risk'
               WHEN s.total_spent >= ${s.vipMinSpend}::numeric OR (s.purchasers >= ${MIN_PURCHASERS_FOR_PERCENTILES} AND s.spend_rank < ${s.vipTopPercent}::numeric) THEN 'VIP'
               WHEN s.purchasers >= ${MIN_PURCHASERS_FOR_PERCENTILES} AND s.spend_rank < ${s.highValueTopPercent}::numeric THEN 'High-value'
               WHEN s.orders_count = 1 AND s.first_order_at >= now() - make_interval(days => ${s.newCustomerDays}::int) THEN 'New'
               WHEN s.orders_count >= 2 THEN 'Returning'
               ELSE 'One-time'
             END AS segment
      FROM scored s
    ),
    upd AS (
      UPDATE customers c SET
        first_order_at = f.first_order_at,
        last_order_at = f.last_order_at,
        orders_count = f.orders_count,
        total_spent = f.total_spent,
        average_order_value = COALESCE(f.aov, 0),
        clv_estimate = f.clv,
        rfm_score = f.rfm,
        segment = f.segment,
        preferred_category = cat.preferred,
        metrics_updated_at = now()
      FROM final f
      LEFT JOIN category cat ON cat.customer_id = f.customer_id
      WHERE c.id = f.customer_id
      RETURNING c.id
    )
    SELECT COUNT(*)::int AS updated FROM upd
  `);
  // Customers without a counted order (or whose only orders were cancelled since the last run).
  const reset = await db().execute(sql`
    UPDATE customers c SET
      first_order_at = NULL, last_order_at = NULL, orders_count = 0, total_spent = 0, average_order_value = 0,
      clv_estimate = NULL, rfm_score = NULL, segment = 'No purchase', preferred_category = NULL, metrics_updated_at = now()
    WHERE NOT EXISTS (
      SELECT 1 FROM orders o WHERE o.customer_id = c.id AND NOT o.is_excluded AND o.cancelled_at IS NULL
    ) AND (c.segment IS DISTINCT FROM 'No purchase' OR c.metrics_updated_at IS NULL)
    RETURNING c.id
  `);
  const updated = (res.rows[0] as { updated: number } | undefined)?.updated ?? 0;
  logger.info("crm.refreshed", { updated, reset: reset.rowCount ?? 0, ms: Date.now() - started });
  return { updated, noPurchase: reset.rowCount ?? 0 };
}

/** Customers who may receive marketing email: Shopify consent state SUBSCRIBED only. */
export const MARKETING_CONSENT_STATES = ["SUBSCRIBED"] as const;
