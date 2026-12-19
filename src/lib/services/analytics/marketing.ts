/**
 * Campaign performance and sales attribution.
 *
 * Attribution is deliberately conservative — an order counts towards a campaign only when:
 *   (a) its last-visit utm_campaign equals the campaign's UTM value (case-insensitive), or
 *   (b) it used one of the campaign's discount codes,
 * and it was placed between the campaign start and end dates (end + 7 days for late conversions).
 * Engagement, reach and clicks are reported next to these figures but never converted into sales.
 *
 * - Spend = posted expenses linked to the campaign (Accounting → Expenses → campaign).
 * - Attributed revenue = net sales of attributed orders (gross − discounts − returns, ex tax and shipping).
 * - ROAS = attributed revenue ÷ spend.  CPA = spend ÷ attributed orders.
 * - Budget utilisation = spend ÷ budget.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { addDays, localDate, startOfLocalDay } from "@/lib/dates";

export const ATTRIBUTION_GRACE_DAYS = 7;

export type CampaignPerformance = {
  id: string;
  code: string;
  name: string;
  status: string;
  objective: string | null;
  channels: string[];
  startDate: string;
  endDate: string | null;
  budget: number;
  spend: number;
  budgetUtilisation: number | null;
  attributedOrders: number;
  attributedNetSales: number;
  attributedGrossProfit: number;
  newCustomers: number;
  roas: number | null;
  cpa: number | null;
  posts: number;
  reach: number | null;
  views: number | null;
  engagements: number;
  sessions: number | null;
  conversionRate: number | null;
  attributionRule: string;
};

export async function campaignPerformance(opts: { ids?: string[]; activeBetween?: { start: string; end: string } } = {}): Promise<CampaignPerformance[]> {
  const campaigns = (
    await db().execute(sql`
      SELECT * FROM campaigns c
      WHERE (${opts.ids ? sql`c.id = ANY(${sql.param(opts.ids)}::uuid[])` : sql`true`})
        AND (${opts.activeBetween ? sql`c.start_date <= ${opts.activeBetween.end} AND COALESCE(c.end_date, CURRENT_DATE) >= ${opts.activeBetween.start}` : sql`true`})
      ORDER BY c.start_date DESC
    `)
  ).rows as Record<string, unknown>[];
  const out: CampaignPerformance[] = [];
  for (const c of campaigns) {
    const start = c.start_date as string;
    const end = (c.end_date as string | null) ?? localDate();
    const from = startOfLocalDay(start);
    const to = startOfLocalDay(addDays(end, ATTRIBUTION_GRACE_DAYS + 1));
    const utm = ((c.utm_campaign as string | null) ?? "").trim().toLowerCase();
    const codes = ((c.discount_codes as string[]) ?? []).map((x) => x.trim().toUpperCase()).filter(Boolean);
    const rules: string[] = [];
    if (utm) rules.push(`utm_campaign = "${utm}"`);
    if (codes.length) rules.push(`discount code in [${codes.join(", ")}]`);

    let orders = 0,
      net = 0,
      gp = 0,
      newCustomers = 0;
    if (rules.length) {
      const [a] = (
        await db().execute(sql`
          WITH att AS (
            SELECT o.* FROM orders o
            WHERE NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to}
              AND ((${utm} <> '' AND lower(o.utm_campaign) = ${utm})
                   OR (${codes.length > 0} AND EXISTS (SELECT 1 FROM unnest(o.discount_codes) dc WHERE upper(dc) = ANY(${sql.param(codes)}::text[]))))
          ),
          ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns, SUM(r.cogs_reversed) AS cogs_rev FROM order_refunds r WHERE r.order_id IN (SELECT id FROM att) GROUP BY r.order_id)
          SELECT COUNT(*)::int AS orders,
                 COALESCE(SUM(att.gross_sales - att.discount_amount - COALESCE(ret.returns, 0)), 0) AS net,
                 COALESCE(SUM(att.gross_sales - att.discount_amount - COALESCE(ret.returns, 0) - (att.cogs - COALESCE(ret.cogs_rev, 0))), 0) AS gp,
                 COUNT(*) FILTER (WHERE att.customer_id IS NOT NULL AND NOT EXISTS (
                   SELECT 1 FROM orders e WHERE e.customer_id = att.customer_id AND NOT e.is_excluded AND e.processed_at < att.processed_at))::int AS new_customers
          FROM att LEFT JOIN ret ON ret.order_id = att.id
        `)
      ).rows as Record<string, string>[];
      orders = Number(a.orders);
      net = Number(a.net);
      gp = Number(a.gp);
      newCustomers = Number(a.new_customers);
    }
    const [sp] = (
      await db().execute(sql`SELECT COALESCE(SUM(amount), 0) AS spend FROM expenses WHERE campaign_id = ${c.id as string} AND status = 'posted'`)
    ).rows as { spend: string }[];
    const [so] = (
      await db().execute(sql`
        SELECT COUNT(*)::int AS posts, SUM(reach) AS reach, SUM(views) AS views,
               COALESCE(SUM(COALESCE(reactions,0) + COALESCE(likes,0) + COALESCE(comments,0) + COALESCE(shares,0) + COALESCE(reposts,0) + COALESCE(saves,0)), 0) AS eng
        FROM social_posts WHERE campaign_id = ${c.id as string}
      `)
    ).rows as Record<string, string | null>[];
    const [tr] = (await db().execute(sql`SELECT SUM(sessions)::int AS sessions FROM campaign_traffic WHERE campaign_id = ${c.id as string}`)).rows as { sessions: number | null }[];
    const spend = Number(sp.spend);
    const budget = Number(c.budget);
    out.push({
      id: c.id as string,
      code: c.code as string,
      name: c.name as string,
      status: c.status as string,
      objective: (c.objective as string | null) ?? null,
      channels: (c.channels as string[]) ?? [],
      startDate: start,
      endDate: (c.end_date as string | null) ?? null,
      budget,
      spend,
      budgetUtilisation: budget > 0 ? spend / budget : null,
      attributedOrders: orders,
      attributedNetSales: Math.round(net * 100) / 100,
      attributedGrossProfit: Math.round(gp * 100) / 100,
      newCustomers,
      roas: spend > 0 && rules.length ? net / spend : null,
      cpa: orders > 0 && spend > 0 ? spend / orders : null,
      posts: Number(so.posts),
      reach: so.reach === null ? null : Number(so.reach),
      views: so.views === null ? null : Number(so.views),
      engagements: Number(so.eng ?? 0),
      sessions: tr?.sessions ?? null,
      conversionRate: tr?.sessions ? orders / tr.sessions : null,
      attributionRule: rules.length ? rules.join(" or ") : "No UTM campaign or discount code set — sales cannot be attributed",
    });
  }
  return out;
}

/** Marketing spend for a period from the ledger marketing accounts and from campaign-linked expenses. */
export async function marketingSpend(p: { start: string; end: string }) {
  const [r] = (
    await db().execute(sql`
      SELECT
        COALESCE((SELECT SUM(jl.debit - jl.credit) FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
                  WHERE je.status = 'posted' AND a.subtype = 'marketing' AND je.entry_date BETWEEN ${p.start} AND ${p.end}), 0) AS ledger_spend,
        COALESCE((SELECT SUM(amount) FROM expenses WHERE status = 'posted' AND campaign_id IS NOT NULL AND expense_date BETWEEN ${p.start} AND ${p.end}), 0) AS campaign_spend
    `)
  ).rows as Record<string, string>[];
  return { ledgerSpend: Number(r.ledger_spend), campaignLinkedSpend: Number(r.campaign_spend) };
}

/** Orders whose UTM source names a social network, as a separate (non-campaign) view. */
export async function socialReferredSales(p: { start: string; end: string }) {
  const from = startOfLocalDay(p.start);
  const to = startOfLocalDay(addDays(p.end, 1));
  const r = (
    await db().execute(sql`
      SELECT lower(COALESCE(o.utm_source, o.referrer_source)) AS source, COUNT(*)::int AS orders, SUM(o.gross_sales - o.discount_amount) AS sales
      FROM orders o
      WHERE NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to}
        AND lower(COALESCE(o.utm_source, o.referrer_source, '')) ~ '(instagram|facebook|fb|ig|tiktok|threads|meta|pinterest|youtube|linkedin|twitter|x\\.com)'
      GROUP BY 1 ORDER BY 3 DESC
    `)
  ).rows as { source: string; orders: number; sales: string }[];
  return r.map((x) => ({ source: x.source, orders: x.orders, sales: Number(x.sales) }));
}
