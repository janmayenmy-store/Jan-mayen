/**
 * Sales analytics — the single source of truth for every sales figure in the ERP (dashboard,
 * reports, exports and the AI assistant all call these functions).
 *
 * Definitions (MYR, excluding tax unless stated; periods are local calendar days in the business timezone):
 * - Orders in a period: orders whose processed date falls in the period, excluding test orders and
 *   orders cancelled before any payment was captured ("excluded" orders).
 * - Gross sales: original unit price × quantity sold (after order edits).
 * - Discounts: line and order discounts allocated to products.
 * - Returns: refunded product value, counted on the refund date (as Shopify's sales reports do).
 * - Net sales = gross sales − discounts − returns.
 * - Shipping income: shipping charged after shipping discounts, minus shipping refunded.
 * - Taxes: tax charged minus tax refunded.  Total sales = net sales + shipping income + taxes.
 * - AOV = (gross sales − discounts) / orders  (Shopify's definition: excludes shipping, tax and returns).
 * - COGS: units sold × unit cost captured when the order was imported (ERP weighted-average cost, else
 *   Shopify unit cost), minus the cost of restocked returns. Lines with no known cost are counted and
 *   reported as "cost coverage" — they are never filled with an assumed cost.
 * - Gross profit = net sales − COGS.
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { BUSINESS_TZ, periodBounds, type Period } from "@/lib/dates";
import { toSen } from "@/lib/money";

const myr = (v: unknown) => toSen(v as string) / 100;
const int = (v: unknown) => Number(v ?? 0);

async function rows<T>(q: SQL): Promise<T[]> {
  const r = await db().execute(q);
  return r.rows as T[];
}

/** SQL fragment: order is counted in reporting. */
const COUNTED = sql`NOT o.is_excluded`;

export type SalesSummary = {
  period: Period;
  orders: number;
  units: number;
  unitsReturned: number;
  grossSales: number;
  discounts: number;
  returns: number;
  netSales: number;
  shippingIncome: number;
  taxes: number;
  totalSales: number;
  aov: number | null;
  cogs: number;
  grossProfit: number;
  grossMargin: number | null;
  /** Number of refunds issued in the period (count, not money). */
  refunds: number;
  customers: number;
  newCustomers: number;
  returningCustomers: number;
  /** Order lines in the period without a known unit cost (COGS understated by their cost). */
  linesMissingCost: number;
  unitsMissingCost: number;
  gatewayFeesActual: number;
  gatewayFeesEstimated: number;
  amountReceived: number;
};

export async function salesSummary(p: Period): Promise<SalesSummary> {
  const { from, to } = periodBounds(p);
  const [o] = await rows<Record<string, string>>(sql`
    SELECT COUNT(*)::int AS orders,
           COALESCE(SUM(o.gross_sales), 0) AS gross_sales,
           COALESCE(SUM(o.discount_amount), 0) AS discounts,
           COALESCE(SUM(o.shipping_income), 0) AS shipping_income,
           COALESCE(SUM(o.total_tax), 0) AS taxes,
           COALESCE(SUM(o.cogs), 0) AS cogs,
           COALESCE(SUM(o.gateway_fees_actual), 0) AS fees_actual,
           COALESCE(SUM(CASE WHEN o.gateway_fees_actual = 0 THEN o.gateway_fees_estimated ELSE 0 END), 0) AS fees_estimated,
           COALESCE(SUM(o.amount_received), 0) AS amount_received,
           COUNT(DISTINCT o.customer_id)::int AS customers,
           COUNT(DISTINCT o.customer_id) FILTER (WHERE NOT EXISTS (
             SELECT 1 FROM orders e WHERE e.customer_id = o.customer_id AND NOT e.is_excluded AND e.processed_at < ${from}
           ))::int AS new_customers
    FROM orders o
    WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND ${COUNTED}
  `);
  const [l] = await rows<Record<string, string>>(sql`
    SELECT COALESCE(SUM(l.quantity), 0)::int AS units,
           COUNT(*) FILTER (WHERE l.cost_source = 'missing' AND l.quantity > 0)::int AS lines_missing,
           COALESCE(SUM(l.quantity) FILTER (WHERE l.cost_source = 'missing'), 0)::int AS units_missing
    FROM order_lines l JOIN orders o ON o.id = l.order_id
    WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND ${COUNTED}
  `);
  const [r] = await rows<Record<string, string>>(sql`
    SELECT COUNT(*) FILTER (WHERE r.total_refunded > 0)::int AS refunds,
           COALESCE(SUM(r.returns_amount), 0) AS returns,
           COALESCE(SUM(r.shipping_refunded), 0) AS shipping_refunded,
           COALESCE(SUM(r.tax_refunded), 0) AS tax_refunded,
           COALESCE(SUM(r.cogs_reversed), 0) AS cogs_reversed,
           COALESCE((SELECT SUM(rl.quantity) FROM order_refund_lines rl JOIN order_refunds r2 ON r2.id = rl.refund_id JOIN orders o2 ON o2.id = r2.order_id
                     WHERE r2.refunded_at >= ${from} AND r2.refunded_at < ${to} AND NOT o2.is_excluded AND r2.total_refunded > 0), 0)::int AS units_returned
    FROM order_refunds r JOIN orders o ON o.id = r.order_id
    WHERE r.refunded_at >= ${from} AND r.refunded_at < ${to} AND ${COUNTED}
  `);
  const grossSen = toSen(o.gross_sales);
  const discSen = toSen(o.discounts);
  const returnsSen = toSen(r.returns);
  const netSen = grossSen - discSen - returnsSen;
  const shipSen = toSen(o.shipping_income) - toSen(r.shipping_refunded);
  const taxSen = toSen(o.taxes) - toSen(r.tax_refunded);
  const cogsSen = toSen(o.cogs) - toSen(r.cogs_reversed);
  const orders = int(o.orders);
  const customers = int(o.customers);
  const newCustomers = int(o.new_customers);
  return {
    period: p,
    orders,
    units: int(l.units),
    unitsReturned: int(r.units_returned),
    grossSales: grossSen / 100,
    discounts: discSen / 100,
    returns: returnsSen / 100,
    netSales: netSen / 100,
    shippingIncome: shipSen / 100,
    taxes: taxSen / 100,
    totalSales: (netSen + shipSen + taxSen) / 100,
    aov: orders ? Math.round((grossSen - discSen) / orders) / 100 : null,
    cogs: cogsSen / 100,
    grossProfit: (netSen - cogsSen) / 100,
    grossMargin: netSen ? (netSen - cogsSen) / netSen : null,
    refunds: int(r.refunds),
    customers,
    newCustomers,
    returningCustomers: customers - newCustomers,
    linesMissingCost: int(l.lines_missing),
    unitsMissingCost: int(l.units_missing),
    gatewayFeesActual: myr(o.fees_actual),
    gatewayFeesEstimated: myr(o.fees_estimated),
    amountReceived: myr(o.amount_received),
  };
}

export type Grain = "day" | "week" | "month" | "year";

export function grainFor(p: Period): Grain {
  const days = (Date.parse(p.end) - Date.parse(p.start)) / 86_400_000 + 1;
  if (days <= 45) return "day";
  if (days <= 190) return "week";
  if (days <= 1100) return "month";
  return "year";
}

export type SeriesPoint = { bucket: string; orders: number; grossSales: number; netSales: number; grossProfit: number; units: number };

/** Net sales, orders and gross profit per day/week/month/year, with empty buckets filled with zero. */
export async function salesSeries(p: Period, grain: Grain = grainFor(p)): Promise<SeriesPoint[]> {
  const { from, to } = periodBounds(p);
  const g = sql.raw(`'${grain}'`);
  const tz = BUSINESS_TZ;
  const step = sql.raw(`'1 ${grain}'`);
  const data = await rows<Record<string, string>>(sql`
    WITH buckets AS (
      SELECT generate_series(date_trunc(${g}, ${p.start}::date::timestamp), date_trunc(${g}, ${p.end}::date::timestamp), ${step}::interval) AS b
    ),
    o AS (
      SELECT date_trunc(${g}, o.processed_at AT TIME ZONE ${tz}) AS b,
             COUNT(*)::int AS orders, SUM(o.gross_sales) AS gross, SUM(o.discount_amount) AS disc, SUM(o.cogs) AS cogs,
             SUM((SELECT COALESCE(SUM(l.quantity), 0) FROM order_lines l WHERE l.order_id = o.id))::int AS units
      FROM orders o
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND ${COUNTED}
      GROUP BY 1
    ),
    r AS (
      SELECT date_trunc(${g}, r.refunded_at AT TIME ZONE ${tz}) AS b, SUM(r.returns_amount) AS returns, SUM(r.cogs_reversed) AS cogs_rev
      FROM order_refunds r JOIN orders o ON o.id = r.order_id
      WHERE r.refunded_at >= ${from} AND r.refunded_at < ${to} AND ${COUNTED}
      GROUP BY 1
    )
    SELECT to_char(buckets.b, 'YYYY-MM-DD') AS bucket,
           COALESCE(o.orders, 0) AS orders, COALESCE(o.units, 0) AS units,
           COALESCE(o.gross, 0) AS gross, COALESCE(o.disc, 0) AS disc, COALESCE(o.cogs, 0) AS cogs,
           COALESCE(r.returns, 0) AS returns, COALESCE(r.cogs_rev, 0) AS cogs_rev
    FROM buckets LEFT JOIN o ON o.b = buckets.b LEFT JOIN r ON r.b = buckets.b
    ORDER BY buckets.b
  `);
  return data.map((d) => {
    const net = toSen(d.gross) - toSen(d.disc) - toSen(d.returns);
    const cogs = toSen(d.cogs) - toSen(d.cogs_rev);
    return { bucket: d.bucket, orders: int(d.orders), units: int(d.units), grossSales: myr(d.gross), netSales: net / 100, grossProfit: (net - cogs) / 100 };
  });
}

export type Dimension = "product" | "variant" | "collection" | "category" | "size" | "color" | "channel" | "state" | "country" | "customer" | "discount_code" | "gateway" | "utm_source" | "utm_campaign";

export type BreakdownRow = {
  key: string | null;
  label: string;
  orders: number;
  units: number;
  grossSales: number;
  discounts: number;
  netSales: number;
  cogs: number;
  grossProfit: number;
  grossMargin: number | null;
  unitsReturned: number;
  returns: number;
  /** Share of gross sales given away as discounts. */
  discountRate: number | null;
};

/**
 * Sales broken down by a dimension. For "discount_code", an order that used two codes appears under
 * both, so that view's rows can add up to more than the period total.
 * Line-level dimensions (product, size, colour …) use line amounts;
 * order-level dimensions (channel, state, customer …) use order totals. Returns are attributed to the
 * line or order they refund, on the refund date.
 */
export async function salesBreakdown(p: Period, dim: Dimension, opts: { limit?: number; order?: "net" | "units" | "profit" } = {}): Promise<BreakdownRow[]> {
  const { from, to } = periodBounds(p);
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 500);
  const orderBy = opts.order === "units" ? sql`units DESC` : opts.order === "profit" ? sql`profit DESC` : sql`net DESC`;
  const lineDims: Partial<Record<Dimension, { key: SQL; label: SQL; join?: SQL }>> = {
    product: { key: sql`l.product_id::text`, label: sql`COALESCE(p.title, l.title)` },
    variant: { key: sql`l.variant_id::text`, label: sql`COALESCE(p.title, l.title) || COALESCE(' — ' || l.variant_title, '')` },
    collection: { key: sql`COALESCE(p.collection_name, 'Unassigned')`, label: sql`COALESCE(p.collection_name, 'Unassigned')` },
    category: { key: sql`COALESCE(p.category, p.product_type, 'Uncategorised')`, label: sql`COALESCE(p.category, p.product_type, 'Uncategorised')` },
    size: { key: sql`COALESCE(v.size, 'No size')`, label: sql`COALESCE(v.size, 'No size')` },
    color: { key: sql`COALESCE(v.color, 'No colour')`, label: sql`COALESCE(v.color, 'No colour')` },
  };
  const orderDims: Partial<Record<Dimension, { key: SQL; label: SQL }>> = {
    channel: { key: sql`o.channel`, label: sql`o.channel` },
    state: { key: sql`COALESCE(o.ship_state, 'Unknown')`, label: sql`COALESCE(o.ship_state, 'Unknown')` },
    country: { key: sql`COALESCE(o.ship_country, 'Unknown')`, label: sql`COALESCE(o.ship_country, 'Unknown')` },
    customer: { key: sql`o.customer_id::text`, label: sql`COALESCE(NULLIF(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), ''), 'Guest / unknown')` },
    discount_code: { key: sql`COALESCE(dc.code, 'No code')`, label: sql`COALESCE(dc.code, 'No code')` },
    gateway: { key: sql`COALESCE(o.payment_gateways[1], 'Unknown')`, label: sql`COALESCE(o.payment_gateways[1], 'Unknown')` },
    utm_source: { key: sql`COALESCE(o.utm_source, '(none)')`, label: sql`COALESCE(o.utm_source, '(none)')` },
    utm_campaign: { key: sql`COALESCE(o.utm_campaign, '(none)')`, label: sql`COALESCE(o.utm_campaign, '(none)')` },
  };

  let data: Record<string, string>[];
  if (lineDims[dim]) {
    const d = lineDims[dim]!;
    data = await rows(sql`
      WITH s AS (
        SELECT ${d.key} AS k, MAX(${d.label}) AS label, COUNT(DISTINCT o.id)::int AS orders, SUM(l.quantity)::int AS units,
               SUM(l.gross_amount) AS gross, SUM(l.discount_amount) AS disc, SUM(l.cogs_amount) AS cogs
        FROM order_lines l JOIN orders o ON o.id = l.order_id
        LEFT JOIN products p ON p.id = l.product_id LEFT JOIN variants v ON v.id = l.variant_id
        WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND ${COUNTED}
        GROUP BY 1
      ),
      r AS (
        -- Each refund's returns amount (ex tax) is spread over its lines in proportion to line subtotal,
        -- so line-level returns add up exactly to the order-level figure.
        SELECT k, SUM(units_ret)::int AS units_ret, SUM(ret) AS returns, SUM(cogs_rev) AS cogs_rev FROM (
          SELECT ${d.key} AS k, rl.quantity AS units_ret,
                 CASE WHEN SUM(rl.subtotal) OVER (PARTITION BY rf.id) > 0
                      THEN ROUND(rf.returns_amount * rl.subtotal / SUM(rl.subtotal) OVER (PARTITION BY rf.id), 2) ELSE 0 END AS ret,
                 CASE WHEN rl.restock_type IN ('RETURN', 'CANCEL', 'LEGACY_RESTOCK') THEN rl.quantity * COALESCE(l.unit_cost, 0) ELSE 0 END AS cogs_rev
          FROM order_refund_lines rl JOIN order_refunds rf ON rf.id = rl.refund_id JOIN orders o ON o.id = rf.order_id
          LEFT JOIN order_lines l ON l.id = rl.order_line_id
          LEFT JOIN products p ON p.id = l.product_id LEFT JOIN variants v ON v.id = l.variant_id
          WHERE rf.refunded_at >= ${from} AND rf.refunded_at < ${to} AND ${COUNTED} AND rf.total_refunded > 0
        ) x GROUP BY k
      )
      SELECT COALESCE(s.k, r.k) AS k, COALESCE(s.label, '(returned only)') AS label, COALESCE(s.orders, 0) AS orders, COALESCE(s.units, 0) AS units,
             COALESCE(s.gross, 0) AS gross, COALESCE(s.disc, 0) AS disc, COALESCE(s.cogs, 0) - COALESCE(r.cogs_rev, 0) AS cogs,
             COALESCE(r.units_ret, 0) AS units_ret, COALESCE(r.returns, 0) AS returns,
             COALESCE(s.gross, 0) - COALESCE(s.disc, 0) - COALESCE(r.returns, 0) AS net,
             COALESCE(s.gross, 0) - COALESCE(s.disc, 0) - COALESCE(r.returns, 0) - (COALESCE(s.cogs, 0) - COALESCE(r.cogs_rev, 0)) AS profit
      FROM s FULL JOIN r ON COALESCE(r.k, '__null__') = COALESCE(s.k, '__null__')
      ORDER BY ${orderBy} NULLS LAST
      LIMIT ${limit}
    `);
  } else {
    const d = orderDims[dim]!;
    const dcJoin = dim === "discount_code" ? sql`LEFT JOIN LATERAL unnest(CASE WHEN cardinality(o.discount_codes) = 0 THEN ARRAY[NULL]::text[] ELSE o.discount_codes END) AS dc(code) ON true` : sql``;
    data = await rows(sql`
      WITH s AS (
        SELECT ${d.key} AS k, MAX(${d.label}) AS label, COUNT(DISTINCT o.id)::int AS orders,
               SUM((SELECT COALESCE(SUM(l.quantity), 0) FROM order_lines l WHERE l.order_id = o.id))::int AS units,
               SUM(o.gross_sales) AS gross, SUM(o.discount_amount) AS disc, SUM(o.cogs) AS cogs
        FROM orders o LEFT JOIN customers c ON c.id = o.customer_id ${dcJoin}
        WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND ${COUNTED}
        GROUP BY 1
      ),
      r AS (
        SELECT ${d.key} AS k, SUM(rf.returns_amount) AS returns, SUM(rf.cogs_reversed) AS cogs_rev,
               SUM((SELECT COALESCE(SUM(rl.quantity), 0) FROM order_refund_lines rl WHERE rl.refund_id = rf.id))::int AS units_ret
        FROM order_refunds rf JOIN orders o ON o.id = rf.order_id LEFT JOIN customers c ON c.id = o.customer_id ${dcJoin}
        WHERE rf.refunded_at >= ${from} AND rf.refunded_at < ${to} AND ${COUNTED} AND rf.total_refunded > 0
        GROUP BY 1
      )
      SELECT COALESCE(s.k, r.k) AS k, COALESCE(s.label, '(returned only)') AS label, COALESCE(s.orders, 0) AS orders, COALESCE(s.units, 0) AS units,
             COALESCE(s.gross, 0) AS gross, COALESCE(s.disc, 0) AS disc, COALESCE(s.cogs, 0) - COALESCE(r.cogs_rev, 0) AS cogs,
             COALESCE(r.units_ret, 0) AS units_ret, COALESCE(r.returns, 0) AS returns,
             COALESCE(s.gross, 0) - COALESCE(s.disc, 0) - COALESCE(r.returns, 0) AS net,
             COALESCE(s.gross, 0) - COALESCE(s.disc, 0) - COALESCE(r.returns, 0) - (COALESCE(s.cogs, 0) - COALESCE(r.cogs_rev, 0)) AS profit
      FROM s FULL JOIN r ON COALESCE(r.k, '__null__') = COALESCE(s.k, '__null__')
      ORDER BY ${orderBy} NULLS LAST
      LIMIT ${limit}
    `);
  }
  return data.map((d) => {
    const net = toSen(d.net);
    const gross = toSen(d.gross);
    return {
      key: d.k ?? null,
      label: d.label,
      orders: int(d.orders),
      units: int(d.units),
      grossSales: gross / 100,
      discounts: myr(d.disc),
      netSales: net / 100,
      cogs: myr(d.cogs),
      grossProfit: myr(d.profit),
      grossMargin: net ? toSen(d.profit) / net : null,
      unitsReturned: int(d.units_ret),
      returns: myr(d.returns),
      discountRate: gross ? toSen(d.disc) / gross : null,
    };
  });
}

export const pctChange = (current: number, previous: number): number | null => (previous === 0 ? null : (current - previous) / Math.abs(previous));
