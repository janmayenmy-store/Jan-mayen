/**
 * Customer analytics: acquisition, retention, repeat purchase rate, segment mix and CLV.
 * Customer metrics come from services/crm.ts (refreshed nightly and on demand).
 *
 * - Repeat purchase rate: customers with 2+ counted orders ÷ customers with 1+ counted order (all time).
 * - Retention rate (period): customers who ordered in the previous period of equal length and
 *   ordered again in this period ÷ customers who ordered in the previous period.
 * - New customers: first counted order falls in the period.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { periodBounds, previousPeriod, type Period } from "@/lib/dates";

export async function customerOverview(p: Period) {
  const { from, to } = periodBounds(p);
  const prev = periodBounds(previousPeriod(p));
  const [r] = (
    await db().execute(sql`
      WITH counted AS (
        SELECT customer_id, processed_at FROM orders WHERE customer_id IS NOT NULL AND NOT is_excluded AND cancelled_at IS NULL
      ),
      firsts AS (SELECT customer_id, MIN(processed_at) AS first_at, COUNT(*) AS n FROM counted GROUP BY customer_id),
      prev_buyers AS (SELECT DISTINCT customer_id FROM counted WHERE processed_at >= ${prev.from} AND processed_at < ${prev.to}),
      cur_buyers AS (SELECT DISTINCT customer_id FROM counted WHERE processed_at >= ${from} AND processed_at < ${to})
      SELECT
        (SELECT COUNT(*) FROM customers)::int AS total_customers,
        (SELECT COUNT(*) FROM firsts)::int AS purchasers,
        (SELECT COUNT(*) FROM firsts WHERE n >= 2)::int AS repeat_purchasers,
        (SELECT COUNT(*) FROM firsts WHERE first_at >= ${from} AND first_at < ${to})::int AS new_customers,
        (SELECT COUNT(*) FROM cur_buyers)::int AS active_customers,
        (SELECT COUNT(*) FROM prev_buyers)::int AS prev_buyers,
        (SELECT COUNT(*) FROM prev_buyers pb WHERE EXISTS (SELECT 1 FROM cur_buyers cb WHERE cb.customer_id = pb.customer_id))::int AS retained,
        (SELECT COUNT(*) FROM customers WHERE email_marketing_state = 'SUBSCRIBED')::int AS subscribed,
        (SELECT AVG(clv_estimate) FROM customers WHERE orders_count > 0) AS avg_clv,
        (SELECT MAX(metrics_updated_at) FROM customers) AS metrics_updated_at
    `)
  ).rows as Record<string, string | number | null>[];
  const num = (k: string) => Number(r[k] ?? 0);
  return {
    totalCustomers: num("total_customers"),
    purchasers: num("purchasers"),
    repeatPurchasers: num("repeat_purchasers"),
    repeatPurchaseRate: num("purchasers") ? num("repeat_purchasers") / num("purchasers") : null,
    newCustomers: num("new_customers"),
    activeCustomers: num("active_customers"),
    previousPeriodBuyers: num("prev_buyers"),
    retainedCustomers: num("retained"),
    retentionRate: num("prev_buyers") ? num("retained") / num("prev_buyers") : null,
    marketingSubscribed: num("subscribed"),
    averageClv: r.avg_clv === null ? null : Math.round(Number(r.avg_clv) * 100) / 100,
    metricsUpdatedAt: (r.metrics_updated_at as string | null) ?? null,
  };
}

export async function segmentMix() {
  const rows = (
    await db().execute(sql`
      SELECT COALESCE(segment, 'Not calculated') AS segment, COUNT(*)::int AS customers,
             COALESCE(SUM(total_spent), 0) AS revenue, COALESCE(AVG(NULLIF(average_order_value, 0)), 0) AS aov,
             COUNT(*) FILTER (WHERE email_marketing_state = 'SUBSCRIBED')::int AS subscribed
      FROM customers GROUP BY 1 ORDER BY SUM(total_spent) DESC NULLS LAST
    `)
  ).rows as { segment: string; customers: number; revenue: string; aov: string; subscribed: number }[];
  return rows.map((r) => ({ segment: r.segment, customers: r.customers, revenue: Number(r.revenue), aov: Math.round(Number(r.aov) * 100) / 100, subscribed: r.subscribed }));
}

export async function topCustomers(limit = 10) {
  const rows = (
    await db().execute(sql`
      SELECT id, first_name, last_name, email, city, state, orders_count, total_spent, average_order_value, clv_estimate, segment, last_order_at
      FROM customers WHERE orders_count > 0 ORDER BY total_spent DESC LIMIT ${limit}
    `)
  ).rows as Record<string, string | number | null>[];
  return rows.map((r) => ({
    id: r.id as string,
    name: [r.first_name, r.last_name].filter(Boolean).join(" ") || "Unnamed customer",
    email: r.email as string | null,
    location: [r.city, r.state].filter(Boolean).join(", ") || null,
    orders: Number(r.orders_count),
    netRevenue: Number(r.total_spent),
    aov: Number(r.average_order_value),
    clv: r.clv_estimate === null ? null : Number(r.clv_estimate),
    segment: r.segment as string | null,
    lastOrderAt: r.last_order_at as string | null,
  }));
}
