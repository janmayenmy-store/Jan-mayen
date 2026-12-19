/**
 * Read-only tools for the AI business assistant. Every tool calls the same analytics functions as the
 * dashboard and reports, checks the user's permissions, and returns the period, data sources and
 * definitions together with the figures so the assistant can cite them.
 */
import { z } from "zod";
import { desc, sql } from "drizzle-orm";
import { can, type Permission } from "@/lib/auth/rbac";
import type { Role } from "@/lib/db/schema";
import { db, schema } from "@/lib/db";
import { BUSINESS_TZ, localDate, previousPeriod, type Period } from "@/lib/dates";
import { salesBreakdown, salesSeries, salesSummary, type Dimension } from "@/lib/services/analytics/sales";
import { balanceSheet, cashFlow, ledgerCoverage, profitAndLoss } from "@/lib/services/analytics/finance";
import { inventoryValuation, lowStock, stockAgeing, stockMovers } from "@/lib/services/analytics/inventory";
import { productInsights } from "@/lib/services/analytics/products";
import { customerOverview, segmentMix, topCustomers } from "@/lib/services/analytics/customers";
import { bestPostingTimes, followerGrowth, socialSummary, topPosts } from "@/lib/services/analytics/social";
import { campaignPerformance, socialReferredSales } from "@/lib/services/analytics/marketing";
import { SEGMENT_RULES } from "@/lib/services/crm";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const periodSchema = z.object({ start: date, end: date }).refine((p) => p.start <= p.end, "start must be on or before end");

const SALES_DEFS =
  "Net sales = gross sales − discounts − returns (ex tax, ex shipping). Returns counted on refund date. Orders exclude test orders and orders cancelled before payment. AOV = (gross − discounts) / orders. Gross profit = net sales − COGS (cost captured at import; lines without cost are counted in linesMissingCost and excluded).";

type ToolDef = {
  name: string;
  description: string;
  input_schema: Record<string, unknown>;
  permissions: Permission[];
  run: (input: Record<string, unknown>, ctx: { role: Role }) => Promise<unknown>;
};

const periodProps = {
  start: { type: "string", description: "First day of the period, YYYY-MM-DD (business timezone Asia/Kuala_Lumpur)" },
  end: { type: "string", description: "Last day of the period (inclusive), YYYY-MM-DD" },
};

const withMeta = (period: Period | null, sources: string[], data: unknown, extra: Record<string, unknown> = {}) => ({ period, sources, ...extra, data });

function stripFinancials<T extends Record<string, unknown>>(row: T, role: Role): T {
  if (can(role, "dashboard.financials") || can(role, "reports.financial")) return row;
  const { cogs: _c, grossProfit: _g, grossMargin: _m, ...rest } = row as Record<string, unknown>;
  return { ...rest, financialsHidden: true } as unknown as T;
}

export const TOOLS: ToolDef[] = [
  {
    name: "get_sales_summary",
    description: `Sales totals for a period, optionally with the previous period of equal length for comparison. ${SALES_DEFS}`,
    input_schema: { type: "object", properties: { ...periodProps, compare_previous: { type: "boolean", description: "Also return the previous period" } }, required: ["start", "end"] },
    permissions: ["sales.view"],
    run: async (input, { role }) => {
      const p = periodSchema.parse(input);
      const cur = stripFinancials(await salesSummary(p), role);
      const prev = input.compare_previous ? stripFinancials(await salesSummary(previousPeriod(p)), role) : undefined;
      return withMeta(p, ["orders", "order_lines", "order_refunds (synced from Shopify)"], { current: cur, previous: prev }, { definitions: SALES_DEFS, previousPeriod: prev ? previousPeriod(p) : undefined });
    },
  },
  {
    name: "get_sales_trend",
    description: "Net sales, orders, units and gross profit per day, week, month or year in a period (empty periods are zero).",
    input_schema: { type: "object", properties: { ...periodProps, grain: { type: "string", enum: ["day", "week", "month", "year"] } }, required: ["start", "end"] },
    permissions: ["sales.view"],
    run: async (input, { role }) => {
      const p = periodSchema.parse(input);
      const grain = z.enum(["day", "week", "month", "year"]).optional().parse(input.grain);
      const series = await salesSeries(p, grain);
      return withMeta(p, ["orders", "order_refunds"], series.map((s) => stripFinancials(s, role)), { definitions: SALES_DEFS });
    },
  },
  {
    name: "get_sales_breakdown",
    description:
      "Sales for a period broken down by product, variant, collection, category, size, color, channel, state, country, customer, discount_code, gateway, utm_source or utm_campaign. Includes units, net sales, returns, discount rate and (if permitted) gross profit and margin.",
    input_schema: {
      type: "object",
      properties: {
        ...periodProps,
        dimension: { type: "string", enum: ["product", "variant", "collection", "category", "size", "color", "channel", "state", "country", "customer", "discount_code", "gateway", "utm_source", "utm_campaign"] },
        order_by: { type: "string", enum: ["net", "units", "profit"] },
        limit: { type: "integer", minimum: 1, maximum: 100 },
      },
      required: ["start", "end", "dimension"],
    },
    permissions: ["sales.view"],
    run: async (input, { role }) => {
      const p = periodSchema.parse(input);
      const dim = z.enum(["product", "variant", "collection", "category", "size", "color", "channel", "state", "country", "customer", "discount_code", "gateway", "utm_source", "utm_campaign"]).parse(input.dimension) as Dimension;
      if (dim === "customer" && !can(role, "customers.view")) throw new Error("You do not have permission to view customer-level sales");
      const order = z.enum(["net", "units", "profit"]).optional().parse(input.order_by);
      const rows = await salesBreakdown(p, dim, { limit: Number(input.limit ?? 20), order: order === "profit" && !can(role, "dashboard.financials") ? "net" : order });
      return withMeta(p, ["orders", "order_lines", "order_refunds", "products", "variants"], rows.map((r) => stripFinancials(r, role)), { definitions: SALES_DEFS });
    },
  },
  {
    name: "get_financial_statement",
    description:
      "Management accounts from the ERP ledger: profit_and_loss or cash_flow for a period, or balance_sheet as at the end date. These are management figures, not statutory accounts. Also reports how many orders in the period are not yet posted to the ledger.",
    input_schema: { type: "object", properties: { statement: { type: "string", enum: ["profit_and_loss", "balance_sheet", "cash_flow"] }, ...periodProps }, required: ["statement", "start", "end"] },
    permissions: ["reports.financial"],
    run: async (input) => {
      const p = periodSchema.parse(input);
      const st = z.enum(["profit_and_loss", "balance_sheet", "cash_flow"]).parse(input.statement);
      const data = st === "profit_and_loss" ? await profitAndLoss(p) : st === "cash_flow" ? await cashFlow(p) : await balanceSheet(p.end);
      return withMeta(st === "balance_sheet" ? { start: p.end, end: p.end } : p, ["journal_entries", "journal_lines (management ledger)"], data, {
        coverage: await ledgerCoverage(p),
        note: "Management accounts. Statutory statements are prepared by the company's accountant.",
      });
    },
  },
  {
    name: "get_inventory_status",
    description:
      "Inventory views: 'valuation' (units and value at cost per warehouse), 'low_stock' (at or below reorder point), 'movers' (units sold, sell-through and classification fast/steady/slow/dead for a period), 'dead_stock', or 'ageing' (FIFO age buckets).",
    input_schema: { type: "object", properties: { view: { type: "string", enum: ["valuation", "low_stock", "movers", "dead_stock", "ageing"] }, ...periodProps, limit: { type: "integer", minimum: 1, maximum: 200 } }, required: ["view"] },
    permissions: ["inventory.view"],
    run: async (input, { role }) => {
      const view = z.enum(["valuation", "low_stock", "movers", "dead_stock", "ageing"]).parse(input.view);
      const limit = Number(input.limit ?? 30);
      const p = input.start && input.end ? periodSchema.parse(input) : { start: localDate(new Date(Date.now() - 29 * 86_400_000)), end: localDate() };
      if ((view === "valuation" || view === "ageing") && !can(role, "inventory.valuation")) throw new Error("You do not have permission to view inventory values");
      const data =
        view === "valuation"
          ? await inventoryValuation()
          : view === "low_stock"
            ? await lowStock(limit)
            : view === "ageing"
              ? await stockAgeing()
              : await stockMovers(p, { limit, classification: view === "dead_stock" ? "dead" : undefined });
      return withMeta(view === "movers" || view === "dead_stock" ? p : null, ["stock_levels", "stock_movements", "cost_layers", "variants"], data, {
        definitions: "Unit cost = ERP weighted-average landed cost, else Shopify unit cost; units without cost are excluded from values. Sell-through = sold ÷ (sold + on hand). Dead stock = on hand with no sale in the dead-stock window (Settings → Inventory).",
      });
    },
  },
  {
    name: "get_product_insights",
    description: "Per-product performance for a period with sell-through, return rate, discount rate, days of cover, stock age and rule-based recommendations. Optional title search.",
    input_schema: { type: "object", properties: { ...periodProps, search: { type: "string" }, limit: { type: "integer", minimum: 1, maximum: 100 } }, required: ["start", "end"] },
    permissions: ["products.view"],
    run: async (input, { role }) => {
      const p = periodSchema.parse(input);
      let rows = await productInsights(p, 500);
      if (typeof input.search === "string" && input.search.trim()) rows = rows.filter((r) => r.label.toLowerCase().includes((input.search as string).toLowerCase()));
      return withMeta(p, ["orders", "order_lines", "order_refunds", "stock_levels", "products"], rows.slice(0, Number(input.limit ?? 20)).map((r) => stripFinancials(r, role)), {
        definitions: "Recommendations are fixed rules over the figures shown (see Products → Intelligence), not forecasts.",
      });
    },
  },
  {
    name: "get_customer_metrics",
    description: "Customer acquisition, retention, repeat purchase rate, segment mix (New, Returning, VIP, High-value, Inactive, At-risk, One-time, No purchase) and average CLV. Top customers include names only for users allowed to see customer details.",
    input_schema: { type: "object", properties: { ...periodProps }, required: ["start", "end"] },
    permissions: ["customers.view"],
    run: async (input, { role }) => {
      const p = periodSchema.parse(input);
      const [overview, segments, top] = await Promise.all([customerOverview(p), segmentMix(), topCustomers(10)]);
      const pii = can(role, "customers.pii");
      return withMeta(p, ["customers", "orders"], { overview, segments, topCustomers: top.map((c) => (pii ? { ...c, email: undefined } : { ...c, name: "(hidden)", email: undefined })) }, { segmentRules: SEGMENT_RULES });
    },
  },
  {
    name: "get_social_performance",
    description:
      "Social media performance from Buffer for a period: per-channel posts, reach, views, engagements and engagement rate; best day, hour and format; top posts; follower growth (only where follower snapshots were entered or imported — the Buffer API does not provide follower counts). Engagement is not sales.",
    input_schema: { type: "object", properties: { ...periodProps }, required: ["start", "end"] },
    permissions: ["social.view"],
    run: async (input) => {
      const p = periodSchema.parse(input);
      const [summary, timing, posts, followers] = await Promise.all([socialSummary(p), bestPostingTimes(p), topPosts(p, 5), followerGrowth(p)]);
      return withMeta(p, ["social_posts", "social_channels (Buffer)", "social_follower_snapshots (manual/CSV)"], { summary, timing, topPosts: posts.map((x) => ({ ...x, text: x.text?.slice(0, 160) })), followers });
    },
  },
  {
    name: "get_campaign_performance",
    description:
      "Marketing campaigns with spend, budget use, attributed orders and net sales, ROAS, CPA, new customers and social engagement. Attribution counts only orders with the campaign's UTM campaign or discount code. Also returns orders referred by social networks (UTM source) for a period.",
    input_schema: { type: "object", properties: { campaign_code: { type: "string" }, ...periodProps } },
    permissions: ["marketing.view"],
    run: async (input) => {
      const p = input.start && input.end ? periodSchema.parse(input) : null;
      let rows = await campaignPerformance(p ? { activeBetween: p } : {});
      if (typeof input.campaign_code === "string" && input.campaign_code) rows = rows.filter((r) => r.code.toLowerCase() === (input.campaign_code as string).toLowerCase() || r.name.toLowerCase().includes((input.campaign_code as string).toLowerCase()));
      return withMeta(p, ["campaigns", "orders (UTM / discount codes)", "expenses", "social_posts"], { campaigns: rows, socialReferred: p ? await socialReferredSales(p) : undefined });
    },
  },
  {
    name: "get_data_freshness",
    description: "When each Shopify and Buffer dataset was last synced successfully, any recent sync failures, and open sync errors. Use this when the user asks whether data is up to date, or before answering about very recent activity.",
    input_schema: { type: "object", properties: {} },
    permissions: ["dashboard.view"],
    run: async () => {
      const states = await db().select().from(schema.syncState).orderBy(desc(schema.syncState.lastSuccessAt));
      const [{ open }] = (await db().execute(sql`SELECT COUNT(*)::int AS open FROM sync_errors WHERE resolved_at IS NULL`)).rows as { open: number }[];
      return withMeta(null, ["sync_state", "sync_errors"], {
        now: new Date().toISOString(),
        datasets: states.map((s) => ({ provider: s.provider, resource: s.resource, lastSuccessAt: s.lastSuccessAt, lastAttemptAt: s.lastAttemptAt, lastError: s.lastError })),
        openSyncErrors: open,
      });
    },
  },
  {
    name: "find_orders",
    description: "Look up orders by order number or list orders in a period (no customer contact details). Returns status, gross sales, discounts, sales after discounts (before returns), refunds, discount codes, UTM campaign and whether the order is excluded from reporting.",
    input_schema: { type: "object", properties: { order_number: { type: "string" }, ...periodProps, limit: { type: "integer", minimum: 1, maximum: 50 } } },
    permissions: ["orders.view"],
    run: async (input) => {
      const limit = Math.min(Number(input.limit ?? 20), 50);
      const num = typeof input.order_number === "string" ? input.order_number.replace(/^#?/, "#") : null;
      const p = input.start && input.end ? periodSchema.parse(input) : null;
      const rows = (
        await db().execute(sql`
          SELECT o.order_number, o.processed_at, o.financial_status, o.fulfillment_status, o.cancelled_at, o.is_excluded, o.excluded_reason,
                 o.gross_sales, o.discount_amount, o.net_sales AS sales_after_discounts_before_returns, o.shipping_income, o.total_tax, o.total_refunded, o.discount_codes, o.utm_campaign, o.channel
          FROM orders o
          WHERE ${num ? sql`o.order_number = ${num}` : sql`true`}
            AND ${p ? sql`(o.processed_at AT TIME ZONE ${BUSINESS_TZ})::date BETWEEN ${p.start}::date AND ${p.end}::date` : sql`true`}
          ORDER BY o.processed_at DESC LIMIT ${limit}
        `)
      ).rows;
      return withMeta(p, ["orders (synced from Shopify)"], rows);
    },
  },
];

export function toolsFor(role: Role) {
  return TOOLS.filter((t) => t.permissions.every((p) => can(role, p)));
}

export async function runTool(name: string, input: unknown, role: Role) {
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw new Error(`Unknown tool ${name}`);
  if (!tool.permissions.every((p) => can(role, p))) throw new Error("You do not have permission to use this data");
  return tool.run((input ?? {}) as Record<string, unknown>, { role });
}
