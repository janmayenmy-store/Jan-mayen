/**
 * Customer directory and profile. Customer records come from Shopify (edited there); the metrics and segment
 * are derived by services/crm.ts from counted orders. Names, emails and phone numbers are personal data and are
 * returned only when the caller passes `pii: true` (permission customers.pii).
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { likeTerm } from "@/lib/page";

export type CustomerSort = "spent" | "orders" | "recent" | "clv" | "name";
export type CustomerFilter = {
  q?: string;
  segment?: string;
  consent?: "subscribed" | "not_subscribed";
  state?: string;
  sort?: CustomerSort;
  page?: number;
  pageSize?: number;
  pii: boolean;
};

const n = (v: unknown) => Number(v ?? 0);
const nn = (v: unknown) => (v === null || v === undefined ? null : Number(v));

/** "Kuala Lumpur" rather than "Kuala Lumpur, Kuala Lumpur" when the city and state are the same. */
export const place = (city: string | null, state: string | null) => (city && state && city.toLowerCase() === state.toLowerCase() ? city : [city, state].filter(Boolean).join(", ") || null);

/** Shown instead of a name to users without the personal-data permission. */
export const customerRef = (id: string) => `Customer ${id.slice(0, 8).toUpperCase()}`;

export function customerWhere(f: Pick<CustomerFilter, "q" | "segment" | "consent" | "state" | "pii">): SQL[] {
  const conds: SQL[] = [sql`TRUE`];
  if (f.q?.trim()) {
    const t = likeTerm(f.q.trim());
    conds.push(
      f.pii
        ? sql`((c.first_name || ' ' || COALESCE(c.last_name, '')) ILIKE ${t} OR c.email ILIKE ${t} OR c.phone ILIKE ${t} OR c.city ILIKE ${t} OR c.state ILIKE ${t})`
        : sql`(c.city ILIKE ${t} OR c.state ILIKE ${t} OR c.preferred_category ILIKE ${t})`,
    );
  }
  if (f.segment === "Not calculated") conds.push(sql`c.segment IS NULL`);
  else if (f.segment) conds.push(sql`c.segment = ${f.segment}`);
  if (f.consent === "subscribed") conds.push(sql`c.email_marketing_state = 'SUBSCRIBED'`);
  else if (f.consent === "not_subscribed") conds.push(sql`c.email_marketing_state IS DISTINCT FROM 'SUBSCRIBED'`);
  if (f.state === "—") conds.push(sql`c.state IS NULL`);
  else if (f.state) conds.push(sql`c.state = ${f.state}`);
  return conds;
}

const ORDER_BY: Record<CustomerSort, SQL> = {
  spent: sql`c.total_spent DESC, c.orders_count DESC, c.id`,
  orders: sql`c.orders_count DESC, c.total_spent DESC, c.id`,
  recent: sql`c.last_order_at DESC NULLS LAST, c.id`,
  clv: sql`c.clv_estimate DESC NULLS LAST, c.id`,
  name: sql`lower(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), c.id`,
};

export async function listCustomers(f: CustomerFilter) {
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const sort = f.sort === "name" && !f.pii ? "spent" : (f.sort ?? "spent");
  const rows = (
    await db().execute(sql`
      SELECT c.id, c.first_name, c.last_name, c.email, c.phone, c.city, c.state, c.country_code,
             c.orders_count, c.total_spent, c.average_order_value, c.clv_estimate, c.segment, c.rfm_score,
             c.first_order_at, c.last_order_at, c.email_marketing_state, c.preferred_category, c.tags,
             COUNT(*) OVER() AS total
      FROM customers c
      WHERE ${sql.join(customerWhere(f), sql` AND `)}
      ORDER BY ${ORDER_BY[sort]}
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
    `)
  ).rows as Record<string, unknown>[];
  return {
    page,
    pageSize,
    total: rows.length ? n(rows[0].total) : 0,
    rows: rows.map((r) => ({
      id: r.id as string,
      name: f.pii ? [r.first_name, r.last_name].filter(Boolean).join(" ") || "Unnamed customer" : customerRef(r.id as string),
      email: f.pii ? ((r.email as string | null) ?? null) : null,
      phone: f.pii ? ((r.phone as string | null) ?? null) : null,
      location: place(r.city as string | null, r.state as string | null),
      city: (r.city as string | null) ?? null,
      state: (r.state as string | null) ?? null,
      orders: n(r.orders_count),
      spent: n(r.total_spent),
      aov: n(r.average_order_value),
      clv: nn(r.clv_estimate),
      segment: (r.segment as string | null) ?? null,
      rfm: (r.rfm_score as string | null) ?? null,
      firstOrderAt: r.first_order_at ? new Date(r.first_order_at as string) : null,
      lastOrderAt: r.last_order_at ? new Date(r.last_order_at as string) : null,
      subscribed: r.email_marketing_state === "SUBSCRIBED",
      marketingState: (r.email_marketing_state as string | null) ?? null,
      preferredCategory: (r.preferred_category as string | null) ?? null,
      tags: (r.tags as string[] | null) ?? [],
    })),
  };
}

export async function customerStates() {
  const rows = (await db().execute(sql`SELECT state, COUNT(*)::int AS n FROM customers WHERE state IS NOT NULL GROUP BY state ORDER BY n DESC, state`)).rows as { state: string; n: number }[];
  return rows;
}

/** Profile, order history, what they buy (product, colour, size) and where their orders came from. */
export async function customerDetail(id: string, pii: boolean) {
  const [c] = (await db().execute(sql`SELECT * FROM customers WHERE id = ${id}`)).rows as Record<string, unknown>[];
  if (!c) return null;

  const orders = (
    await db().execute(sql`
      WITH rf AS (SELECT order_id, SUM(returns_amount + shipping_refunded) AS refunded FROM order_refunds GROUP BY order_id)
      SELECT o.id, o.order_number, o.processed_at, o.financial_status, o.fulfillment_status, o.cancelled_at, o.is_excluded, o.excluded_reason,
             o.net_sales, o.shipping_income, o.total_price, COALESCE(rf.refunded, 0) AS refunded, o.discount_codes,
             o.utm_source, o.utm_medium, o.utm_campaign, o.referrer_source, o.channel,
             (SELECT COALESCE(SUM(l.current_quantity), 0) FROM order_lines l WHERE l.order_id = o.id)::int AS units
      FROM orders o LEFT JOIN rf ON rf.order_id = o.id
      WHERE o.customer_id = ${id}
      ORDER BY o.processed_at DESC
      LIMIT 200
    `)
  ).rows as Record<string, unknown>[];

  const counted = sql`o.customer_id = ${id} AND NOT o.is_excluded AND o.cancelled_at IS NULL`;
  const products = (
    await db().execute(sql`
      SELECT p.id AS product_id, p.title, SUM(l.current_quantity)::int AS units,
             SUM(l.net_amount * l.current_quantity / NULLIF(l.quantity, 0)) AS spent, MAX(o.processed_at) AS last_at
      FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN products p ON p.id = l.product_id
      WHERE ${counted} AND l.current_quantity > 0
      GROUP BY p.id, p.title ORDER BY units DESC, spent DESC LIMIT 12
    `)
  ).rows as Record<string, unknown>[];
  const attr = async (col: "color" | "size") =>
    (
      (
        await db().execute(sql`
          SELECT ${sql.raw(`v.${col}`)} AS label, SUM(l.current_quantity)::int AS units
          FROM order_lines l JOIN orders o ON o.id = l.order_id JOIN variants v ON v.id = l.variant_id
          WHERE ${counted} AND l.current_quantity > 0 AND ${sql.raw(`v.${col}`)} IS NOT NULL
          GROUP BY 1 ORDER BY units DESC LIMIT 6
        `)
      ).rows as { label: string; units: number }[]
    ).map((r) => ({ label: r.label, units: n(r.units) }));
  const [colors, sizes] = await Promise.all([attr("color"), attr("size")]);

  const sources = new Map<string, { orders: number; revenue: number }>();
  for (const o of orders) {
    if (o.is_excluded || o.cancelled_at) continue;
    const key = (o.utm_source as string | null) ? `${o.utm_source}${o.utm_campaign ? ` · ${o.utm_campaign}` : ""}` : (o.referrer_source as string | null) ? `${o.referrer_source} (referrer)` : "Direct / not tracked";
    const s = sources.get(key) ?? { orders: 0, revenue: 0 };
    s.orders += 1;
    s.revenue += n(o.net_sales) + n(o.shipping_income) - n(o.refunded);
    sources.set(key, s);
  }

  return {
    id,
    name: pii ? [c.first_name, c.last_name].filter(Boolean).join(" ") || "Unnamed customer" : customerRef(id),
    email: pii ? ((c.email as string | null) ?? null) : null,
    phone: pii ? ((c.phone as string | null) ?? null) : null,
    taxId: pii ? ((c.tax_id as string | null) ?? null) : null,
    note: pii ? ((c.note as string | null) ?? null) : null,
    city: (c.city as string | null) ?? null,
    state: (c.state as string | null) ?? null,
    country: (c.country as string | null) ?? null,
    postcode: pii ? ((c.postcode as string | null) ?? null) : null,
    shopifyId: (c.shopify_id as string | null) ?? null,
    marketingState: (c.email_marketing_state as string | null) ?? null,
    marketingConsentAt: c.email_marketing_consent_at ? new Date(c.email_marketing_consent_at as string) : null,
    accountState: (c.account_state as string | null) ?? null,
    tags: (c.tags as string[] | null) ?? [],
    createdAtSource: c.created_at_source ? new Date(c.created_at_source as string) : null,
    syncedAt: c.synced_at ? new Date(c.synced_at as string) : null,
    orders: n(c.orders_count),
    spent: n(c.total_spent),
    aov: n(c.average_order_value),
    clv: nn(c.clv_estimate),
    segment: (c.segment as string | null) ?? null,
    rfm: (c.rfm_score as string | null) ?? null,
    preferredCategory: (c.preferred_category as string | null) ?? null,
    firstOrderAt: c.first_order_at ? new Date(c.first_order_at as string) : null,
    lastOrderAt: c.last_order_at ? new Date(c.last_order_at as string) : null,
    metricsUpdatedAt: c.metrics_updated_at ? new Date(c.metrics_updated_at as string) : null,
    orderHistory: orders.map((o) => ({
      id: o.id as string,
      orderNumber: o.order_number as string,
      processedAt: new Date(o.processed_at as string),
      financialStatus: (o.financial_status as string | null) ?? null,
      fulfillmentStatus: (o.fulfillment_status as string | null) ?? null,
      cancelled: Boolean(o.cancelled_at),
      excluded: Boolean(o.is_excluded),
      excludedReason: (o.excluded_reason as string | null) ?? null,
      units: n(o.units),
      netRevenue: n(o.net_sales) + n(o.shipping_income) - n(o.refunded),
      refunded: n(o.refunded),
      discountCodes: (o.discount_codes as string[] | null) ?? [],
      source: (o.utm_source as string | null) ?? (o.referrer_source as string | null) ?? null,
      campaign: (o.utm_campaign as string | null) ?? null,
    })),
    products: products.map((p) => ({ productId: p.product_id as string, title: p.title as string, units: n(p.units), spent: Math.round(n(p.spent) * 100) / 100, lastAt: new Date(p.last_at as string) })),
    colors,
    sizes,
    sources: [...sources.entries()].map(([label, v]) => ({ label, ...v, revenue: Math.round(v.revenue * 100) / 100 })).sort((a, b) => b.orders - a.orders),
  };
}
