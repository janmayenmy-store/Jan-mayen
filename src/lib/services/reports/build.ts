/**
 * Business report assembly: every figure comes from the analytics services, with the period,
 * comparison period and data sources stated in the report itself.
 */
import { formatPeriod, previousPeriod, type Period } from "@/lib/dates";
import type { Kpi, ReportDoc, Sheet } from "@/lib/export";
import { getSettings } from "@/lib/settings";
import { salesBreakdown, salesSeries, salesSummary } from "@/lib/services/analytics/sales";
import { ledgerCoverage, profitAndLoss } from "@/lib/services/analytics/finance";
import { inventoryValuation, lowStock } from "@/lib/services/analytics/inventory";
import { customerOverview } from "@/lib/services/analytics/customers";
import { socialSummary } from "@/lib/services/analytics/social";
import { campaignPerformance } from "@/lib/services/analytics/marketing";
import { db, schema } from "@/lib/db";
import { desc, eq } from "drizzle-orm";

export type ReportType = "daily" | "weekly" | "monthly" | "custom";
export type ReportSections = { financials: boolean };

const TITLES: Record<ReportType, string> = { daily: "Daily business report", weekly: "Weekly business report", monthly: "Monthly business report", custom: "Business report" };

export async function buildBusinessReport(type: ReportType, period: Period, sections: ReportSections = { financials: true }): Promise<ReportDoc> {
  const prev = previousPeriod(period);
  const company = await getSettings("company");
  const [s, sp, pl, plPrev, coverage, series, products, sizes, colours, channels, states, low, inv, cust, social, campaigns] = await Promise.all([
    salesSummary(period),
    salesSummary(prev),
    sections.financials ? profitAndLoss(period) : null,
    sections.financials ? profitAndLoss(prev) : null,
    ledgerCoverage(period),
    salesSeries(period),
    salesBreakdown(period, "product", { limit: 15 }),
    salesBreakdown(period, "size", { limit: 20 }),
    salesBreakdown(period, "color", { limit: 20 }),
    salesBreakdown(period, "channel", { limit: 10 }),
    salesBreakdown(period, "state", { limit: 16 }),
    lowStock(30),
    inventoryValuation(),
    customerOverview(period),
    socialSummary(period),
    campaignPerformance({ activeBetween: period }),
  ]);
  const lastSync = await db()
    .select({ provider: schema.syncState.provider, resource: schema.syncState.resource, at: schema.syncState.lastSuccessAt })
    .from(schema.syncState)
    .orderBy(desc(schema.syncState.lastSuccessAt));
  const shopifyOrdersSync = lastSync.find((x) => x.provider === "shopify" && x.resource === "orders")?.at;
  const bufferSync = lastSync.find((x) => x.provider === "buffer" && x.resource === "posts")?.at;

  const kpis: Kpi[] = [
    { label: "Net sales", value: s.netSales, previous: sp.netSales, format: "money" },
    { label: "Orders", value: s.orders, previous: sp.orders, format: "integer" },
    { label: "Average order value", value: s.aov, previous: sp.aov, format: "money" },
    { label: "Gross sales", value: s.grossSales, previous: sp.grossSales, format: "money" },
    { label: "Discounts", value: s.discounts, previous: sp.discounts, format: "money" },
    { label: "Returns", value: s.returns, previous: sp.returns, format: "money" },
    { label: "Units sold", value: s.units, previous: sp.units, format: "integer" },
    { label: "New customers", value: s.newCustomers, previous: sp.newCustomers, format: "integer" },
    { label: "Returning customers", value: s.returningCustomers, previous: sp.returningCustomers, format: "integer" },
  ];
  if (sections.financials && pl && plPrev) {
    kpis.push(
      { label: "Gross profit", value: s.grossProfit, previous: sp.grossProfit, format: "money" },
      { label: "Gross margin", value: s.grossMargin, previous: sp.grossMargin, format: "percent" },
      { label: "Marketing spend (ledger)", value: pl.totalMarketing, previous: plPrev.totalMarketing, format: "money" },
      { label: "Operating expenses (ledger)", value: pl.totalOperatingExpenses, previous: plPrev.totalOperatingExpenses, format: "money" },
      { label: "Net profit (management)", value: pl.netProfit, previous: plPrev.netProfit, format: "money" },
      { label: "Inventory value at cost", value: inv.value, format: "money" },
    );
  }

  const breakdownCols = [
    { key: "label", label: "Item", format: "text" as const },
    { key: "units", label: "Units", format: "integer" as const },
    { key: "netSales", label: "Net sales", format: "money" as const },
    ...(sections.financials ? [{ key: "grossProfit", label: "Gross profit", format: "money" as const }, { key: "grossMargin", label: "Margin", format: "percent" as const }] : []),
    { key: "unitsReturned", label: "Returned", format: "integer" as const },
    { key: "discountRate", label: "Discount %", format: "percent" as const },
  ];

  const sheets: Sheet[] = [
    {
      name: "Sales trend",
      columns: [
        { key: "bucket", label: "Period starting", format: "date" },
        { key: "orders", label: "Orders", format: "integer" },
        { key: "units", label: "Units", format: "integer" },
        { key: "netSales", label: "Net sales", format: "money" },
        ...(sections.financials ? [{ key: "grossProfit", label: "Gross profit", format: "money" as const }] : []),
      ],
      rows: series,
    },
    { name: "Top products", columns: breakdownCols, rows: products },
    { name: "Sales by size", columns: breakdownCols, rows: sizes },
    { name: "Sales by colour", columns: breakdownCols, rows: colours },
    { name: "Sales by channel", columns: breakdownCols, rows: channels },
    { name: "Sales by state", columns: breakdownCols, rows: states },
  ];
  if (sections.financials && pl) {
    sheets.push({
      name: "Profit and loss (management)",
      columns: [
        { key: "section", label: "Section" },
        { key: "account", label: "Account" },
        { key: "amount", label: "Amount", format: "money" },
      ],
      rows: [
        ...pl.sales.map((l) => ({ section: "Sales", account: `${l.code} ${l.name}`, amount: l.amount })),
        { section: "Net sales", account: "", amount: pl.netSales },
        ...pl.costOfSales.map((l) => ({ section: "Cost of sales", account: `${l.code} ${l.name}`, amount: -l.amount })),
        { section: "Gross profit", account: "", amount: pl.grossProfit },
        ...pl.otherIncome.map((l) => ({ section: "Other income", account: `${l.code} ${l.name}`, amount: l.amount })),
        ...pl.marketing.map((l) => ({ section: "Marketing", account: `${l.code} ${l.name}`, amount: -l.amount })),
        ...pl.operatingExpenses.map((l) => ({ section: "Operating expenses", account: `${l.code} ${l.name}`, amount: -l.amount })),
        { section: "Operating profit", account: "", amount: pl.operatingProfit },
        ...pl.tax.map((l) => ({ section: "Tax", account: `${l.code} ${l.name}`, amount: -l.amount })),
        { section: "Net profit", account: "", amount: pl.netProfit },
      ],
      note: "Management accounts from the ERP ledger. Not statutory financial statements.",
    });
  }
  sheets.push({
    name: "Low stock",
    columns: [
      { key: "product", label: "Product" },
      { key: "variant", label: "Variant" },
      { key: "sku", label: "SKU" },
      { key: "available", label: "Available", format: "integer" },
      { key: "reorderPoint", label: "Reorder point", format: "integer" },
      { key: "reorderQty", label: "Suggested qty", format: "integer" },
    ],
    rows: low,
  });
  if (campaigns.length) {
    sheets.push({
      name: "Campaigns",
      columns: [
        { key: "name", label: "Campaign" },
        { key: "spend", label: "Spend", format: "money" },
        { key: "attributedOrders", label: "Attributed orders", format: "integer" },
        { key: "attributedNetSales", label: "Attributed net sales", format: "money" },
        { key: "roas", label: "ROAS", format: "number" },
        { key: "cpa", label: "CPA", format: "money" },
        { key: "engagements", label: "Engagements", format: "integer" },
        { key: "attributionRule", label: "Attribution rule" },
      ],
      rows: campaigns,
      note: "Lifetime figures for campaigns running in the period. Attributed = orders with the campaign's UTM campaign or discount code, up to 7 days after it ends. Engagement is not counted as sales.",
    });
  }
  sheets.push({
    name: "Social media",
    columns: [
      { key: "service", label: "Network" },
      { key: "name", label: "Channel" },
      { key: "posts", label: "Posts", format: "integer" },
      { key: "reach", label: "Reach", format: "integer" },
      { key: "views", label: "Views", format: "integer" },
      { key: "engagements", label: "Engagements", format: "integer" },
      { key: "avgEngagementRate", label: "Avg. eng. rate", format: "percent" },
    ],
    rows: social.channels,
    note: "From Buffer post metrics (refreshed by Buffer about daily). Follower counts are not available from the Buffer API.",
  });

  const notes: string[] = [
    `Sales figures exclude tax and exclude test orders and orders cancelled before payment. Returns are counted on the refund date.`,
    `Comparison period: ${formatPeriod(prev)}.`,
  ];
  if (s.linesMissingCost) notes.push(`${s.linesMissingCost} order line(s) in the period have no recorded unit cost; COGS and gross profit exclude their cost.`);
  if (sections.financials && coverage.unpostedOrders) notes.push(`${coverage.unpostedOrders} order(s) in the period are not yet posted to the ledger; ledger profit figures are incomplete.`);
  if (sections.financials && s.gatewayFeesEstimated) notes.push(`Estimated gateway fees of RM ${s.gatewayFeesEstimated.toFixed(2)} (from your fee rules) are not in the ledger until the actual fees are recorded.`);
  if (inv.unitsWithoutCost) notes.push(`${inv.unitsWithoutCost} unit(s) in stock have no cost and are excluded from the inventory value.`);
  if (cust.metricsUpdatedAt) notes.push(`Customer metrics last refreshed ${String(cust.metricsUpdatedAt).slice(0, 16).replace("T", " ")}.`);

  return {
    title: `${TITLES[type]} — ${formatPeriod(period)}`,
    subtitle: company.legalName,
    meta: [
      { label: "Period", value: formatPeriod(period) },
      { label: "Generated", value: `${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC` },
      { label: "Sources", value: "ERP records synced from Shopify (orders, refunds, products, inventory) and Buffer (posts, metrics); ERP ledger and expenses" },
      { label: "Last Shopify order sync", value: shopifyOrdersSync ? new Date(shopifyOrdersSync).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "Never" },
      { label: "Last Buffer sync", value: bufferSync ? new Date(bufferSync).toISOString().slice(0, 16).replace("T", " ") + " UTC" : "Never" },
    ],
    kpis,
    sheets,
    notes,
  };
}

export async function reportRecipients(): Promise<string[]> {
  const s = await getSettings("reports");
  return s.recipients;
}

export async function latestReportRun(type: ReportType) {
  const [r] = await db().select().from(schema.reportRuns).where(eq(schema.reportRuns.reportType, type)).orderBy(desc(schema.reportRuns.createdAt)).limit(1);
  return r ?? null;
}
