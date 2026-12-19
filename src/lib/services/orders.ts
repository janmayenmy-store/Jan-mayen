/**
 * Order list and order-level profitability (management view).
 *
 * Order contribution = sales after discounts − returns + shipping charged − shipping refunded
 *                      − (COGS − COGS reversed on restocked returns) − courier cost (entered) − gateway fees
 * Gateway fees use Shopify's actual fee where reported, else the estimate from Settings.
 * Courier cost is entered per order for this view only; the courier invoice itself is booked as an expense.
 */
import { and, desc, eq, ilike, or, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { periodBounds, type Period } from "@/lib/dates";
import { likeTerm } from "@/lib/page";
import { toNumber } from "@/lib/money";

export type OrderFilters = { q?: string; financial?: string; fulfillment?: string; period?: Period | null; excluded?: "only" | "include" | "hide"; pii: boolean };

export function orderWhere(f: OrderFilters): SQL | undefined {
  const w: SQL[] = [];
  const o = schema.orders;
  if (f.q?.trim()) {
    const t = likeTerm(f.q.trim());
    const ors: SQL[] = [ilike(o.orderNumber, t)];
    if (f.pii) ors.push(ilike(o.email, t), sql`EXISTS (SELECT 1 FROM customers c WHERE c.id = ${o.customerId} AND (c.first_name || ' ' || COALESCE(c.last_name, '')) ILIKE ${t})`);
    w.push(or(...ors)!);
  }
  if (f.financial) w.push(eq(o.financialStatus, f.financial.toUpperCase()));
  if (f.fulfillment === "unfulfilled") w.push(sql`${o.cancelledAt} IS NULL AND COALESCE(${o.fulfillmentStatus}, 'UNFULFILLED') IN ('UNFULFILLED', 'PARTIALLY_FULFILLED')`);
  else if (f.fulfillment === "fulfilled") w.push(eq(o.fulfillmentStatus, "FULFILLED"));
  else if (f.fulfillment === "cancelled") w.push(sql`${o.cancelledAt} IS NOT NULL`);
  if (f.period) {
    const { from, to } = periodBounds(f.period);
    w.push(sql`${o.processedAt} >= ${from} AND ${o.processedAt} < ${to}`);
  }
  if (f.excluded === "only") w.push(eq(o.isExcluded, true));
  else if (f.excluded !== "include") w.push(eq(o.isExcluded, false));
  return w.length ? and(...w) : undefined;
}

export async function listOrders(f: OrderFilters, opts: { limit: number; offset: number }) {
  const o = schema.orders;
  const where = orderWhere(f);
  const rows = await db()
    .select({
      id: o.id,
      orderNumber: o.orderNumber,
      processedAt: o.processedAt,
      channel: o.channel,
      financialStatus: o.financialStatus,
      fulfillmentStatus: o.fulfillmentStatus,
      cancelledAt: o.cancelledAt,
      isExcluded: o.isExcluded,
      excludedReason: o.excludedReason,
      grossSales: o.grossSales,
      discountAmount: o.discountAmount,
      netSales: o.netSales,
      shippingIncome: o.shippingIncome,
      totalTax: o.totalTax,
      totalPrice: o.totalPrice,
      totalRefunded: o.totalRefunded,
      cogs: o.cogs,
      discountCodes: o.discountCodes,
      shipState: o.shipState,
      utmSource: o.utmSource,
      utmCampaign: o.utmCampaign,
      customerId: o.customerId,
      customerName: sql<string | null>`NULLIF(TRIM(COALESCE(${schema.customers.firstName}, '') || ' ' || COALESCE(${schema.customers.lastName}, '')), '')`,
    })
    .from(o)
    .leftJoin(schema.customers, eq(schema.customers.id, o.customerId))
    .where(where)
    .orderBy(desc(o.processedAt))
    .limit(opts.limit)
    .offset(opts.offset);
  const [{ total }] = await db().select({ total: sql<number>`count(*)::int` }).from(o).where(where);
  return { rows, total };
}

export async function orderProfit(orderId: string) {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId));
  if (!o) return null;
  const [r] = (
    await db().execute(sql`
      SELECT COALESCE(SUM(returns_amount), 0) AS returns, COALESCE(SUM(shipping_refunded), 0) AS shipping_refunded, COALESCE(SUM(cogs_reversed), 0) AS cogs_reversed
      FROM order_refunds WHERE order_id = ${orderId}`)
  ).rows as Record<string, string>[];
  const [missing] = (await db().execute(sql`SELECT COALESCE(SUM(quantity), 0)::int AS units FROM order_lines WHERE order_id = ${orderId} AND cost_source = 'missing'`)).rows as { units: number }[];
  const salesAfterDiscounts = toNumber(o.netSales);
  const returns = toNumber(r.returns);
  const shipping = toNumber(o.shippingIncome) - toNumber(r.shipping_refunded);
  const cogs = toNumber(o.cogs) - toNumber(r.cogs_reversed);
  const gatewayFees = toNumber(o.gatewayFeesActual) || toNumber(o.gatewayFeesEstimated);
  const courier = o.shippingCost === null ? null : toNumber(o.shippingCost);
  const netSales = salesAfterDiscounts - returns;
  const contribution = netSales + shipping - cogs - gatewayFees - (courier ?? 0);
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    salesAfterDiscounts: round(salesAfterDiscounts),
    returns: round(returns),
    netSales: round(netSales),
    shippingNet: round(shipping),
    cogs: round(cogs),
    grossProfit: round(netSales - cogs),
    gatewayFees: round(gatewayFees),
    gatewayFeesEstimated: !toNumber(o.gatewayFeesActual) && toNumber(o.gatewayFeesEstimated) > 0,
    courierCost: courier,
    contribution: round(contribution),
    contributionMargin: netSales ? contribution / netSales : null,
    unitsMissingCost: missing.units,
  };
}
