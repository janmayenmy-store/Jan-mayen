import Link from "next/link";
import { sql } from "drizzle-orm";
import { PackageOpen, TriangleAlert } from "lucide-react";
import { BarList, HeroKpi, KpiCard, TileStat } from "@/components/charts/kpi";
import { TrendChart } from "@/components/charts/charts";
import { PeriodFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Card, CardBody, CardHeader, Notice, PageHeader, Stat, Table, LinkButton, Badge } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { can } from "@/lib/auth/rbac";
import { formatPeriod, localDate, parsePeriod, presetPeriod, previousPeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";

const formatCompact = (n: number) => new Intl.NumberFormat("en-MY", { notation: "compact", maximumFractionDigits: 1 }).format(n);
import { readParams, type SearchParams } from "@/lib/page";
import { db, schema } from "@/lib/db";
import { getCredentials } from "@/lib/integrations/credentials";
import { salesSeries, salesSummary, grainFor } from "@/lib/services/analytics/sales";
import { ledgerCoverage, profitAndLoss } from "@/lib/services/analytics/finance";
import { inventoryValuation, lowStock } from "@/lib/services/analytics/inventory";
import { bestAndSlowSellers } from "@/lib/services/analytics/products";
import { customerOverview } from "@/lib/services/analytics/customers";
import { socialSummary } from "@/lib/services/analytics/social";
import { marketingSpend } from "@/lib/services/analytics/marketing";

export const metadata = { title: "Overview" };

const none = Promise.resolve(null);

export default async function OverviewPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("dashboard.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const prev = previousPeriod(period);
  const sales = can(user.role, "sales.view");
  const fin = can(user.role, "dashboard.financials");
  const valuation = can(user.role, "inventory.valuation");
  const today = localDate();

  const [s, sp, series, seriesPrev, pl, plPrev, coverage, sellers, lowAll, inv, cust, social, mkt, mktPrev, windows, shopify] = await Promise.all([
    sales ? salesSummary(period) : none,
    sales ? salesSummary(prev) : none,
    sales ? salesSeries(period, grainFor(period)) : none,
    sales ? salesSeries(prev, grainFor(period)) : none,
    fin ? profitAndLoss(period) : none,
    fin ? profitAndLoss(prev) : none,
    fin ? ledgerCoverage(period) : none,
    sales ? bestAndSlowSellers(period, 5) : none,
    lowStock(500),
    valuation ? inventoryValuation() : none,
    can(user.role, "customers.view") ? customerOverview(period) : none,
    can(user.role, "social.view") ? socialSummary(period) : none,
    fin || can(user.role, "marketing.view") ? marketingSpend(period) : none,
    fin || can(user.role, "marketing.view") ? marketingSpend(prev) : none,
    sales ? Promise.all((["today", "7d", "mtd", "ytd"] as const).map((p) => salesSummary(presetPeriod(p, today)))) : none,
    getCredentials("shopify"),
  ]);
  const lowCount = lowAll.length;
  const low = lowAll.slice(0, 8);
  const [orderCount] = await db().select({ n: sql<number>`count(*)::int` }).from(schema.orders);
  const [pendingFulfil] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.orders)
    .where(sql`${schema.orders.cancelledAt} IS NULL AND NOT ${schema.orders.isExcluded} AND COALESCE(${schema.orders.fulfillmentStatus}, 'UNFULFILLED') IN ('UNFULFILLED', 'PARTIALLY_FULFILLED')`);

  const trend =
    series?.map((pt, i) => ({ date: pt.bucket, value: pt.netSales, previous: seriesPrev?.[i]?.netSales ?? null })) ?? [];
  const spend = mkt ? mkt.ledgerSpend : null;
  const qs = new URLSearchParams({ from: period.start, to: period.end }).toString();
  const compareLabel = `vs ${formatPeriod(prev)}`;

  return (
    <>
      <PageHeader
        eyebrow="Executive dashboard"
        title="Overview"
        description={`${formatPeriod(period)} · compared with ${formatPeriod(prev)} · amounts in MYR, excluding tax`}
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <PeriodFilter basePath="/" params={params} preset={period.preset} start={period.start} end={period.end} />
            {can(user.role, "reports.view") && <ExportLinks href={`/api/reports/download?type=custom&${qs}`} formats={["pdf", "xlsx"]} label="Report" />}
          </div>
        }
      />

      {!shopify && (
        <div className="mb-6">
          <Notice tone="caution" title="Shopify is not connected">
            The dashboard shows only records synced from Shopify and entered in the ERP; no sample data is used. {can(user.role, "integrations.manage") ? <Link href="/settings/integrations" className="underline">Connect Shopify</Link> : "Ask an administrator to connect Shopify."}
          </Notice>
        </div>
      )}
      {shopify && orderCount.n === 0 && (
        <div className="mb-6">
          <Notice tone="info" title="No orders synced yet">
            Run the first sync from Settings → Sync, or wait for the scheduled sync.
          </Notice>
        </div>
      )}

      <div className="grid gap-4 lg:grid-cols-12">
        {s && sp && (
          <HeroKpi
            className="lg:col-span-5"
            label="Net sales"
            value={formatMYR(s.netSales)}
            current={s.netSales}
            previous={sp.netSales}
            compareLabel={compareLabel}
            trend={trend.map((t) => t.value)}
            href={`/sales?${qs}&period=custom`}
            stats={[
              { label: "Orders", value: formatNumber(s.orders), current: s.orders, previous: sp.orders },
              { label: "Avg. order", value: formatMYR(s.aov), current: s.aov, previous: sp.aov },
              fin
                ? { label: "Gross profit", value: formatMYR(s.grossProfit), current: s.grossProfit, previous: sp.grossProfit }
                : { label: "Units sold", value: formatNumber(s.units), current: s.units, previous: sp.units },
            ]}
          />
        )}
        {windows && (
          <Card className="lg:col-span-4">
            <CardHeader title="Sales at a glance" description="Net sales to date, excluding tax" />
            <CardBody className="grid grid-cols-2 gap-3">
              {[
                ["Today", windows[0]],
                ["Last 7 days", windows[1]],
                ["Month to date", windows[2]],
                ["Year to date", windows[3]],
              ].map(([label, w]) => {
                const x = w as NonNullable<typeof s>;
                return (
                  <div key={label as string} className="rounded-[18px] bg-white px-4 py-3.5">
                    <div className="text-[12px] font-medium text-mist">{label as string}</div>
                    <div className="num mt-1.5 truncate text-[17px] font-bold tracking-tight">{formatMYR(x.netSales)}</div>
                    <div className="mt-0.5 text-[11.5px] text-mist">{formatNumber(x.orders)} order{x.orders === 1 ? "" : "s"}</div>
                  </div>
                );
              })}
            </CardBody>
          </Card>
        )}
        <div className={cn("grid gap-4", sales ? "lg:col-span-3" : "sm:grid-cols-2 lg:col-span-12")}>
          <TileStat
            value={formatCompact(pendingFulfil.n)}
            icon={PackageOpen}
            label="Awaiting fulfilment"
            sub="Open orders not yet fully shipped"
            href="/orders?fulfillment=unfulfilled"
          />
          <TileStat
            value={lowCount >= 500 ? "500+" : formatCompact(lowCount)}
            icon={TriangleAlert}
            label="Low stock"
            sub="Variants at or below reorder point"
            href="/inventory?view=low"
          />
        </div>
      </div>

      {(s && sp) || inv ? (
        <div className="mt-4 grid grid-cols-2 gap-4 md:grid-cols-3">
          {s && sp && fin && (
            <KpiCard label="Gross profit" value={formatMYR(s.grossProfit)} current={s.grossProfit} previous={sp.grossProfit} compareLabel={compareLabel} hint={`Margin ${formatPct(s.grossMargin)}`} />
          )}
          {fin && pl && plPrev && (
            <>
              <KpiCard label="Net profit (management)" value={formatMYR(pl.netProfit)} current={pl.netProfit} previous={plPrev.netProfit} compareLabel={compareLabel} hint={`Net margin ${formatPct(pl.netMargin)}${pl.totalOtherIncome ? ` · includes ${formatMYR(pl.totalOtherIncome)} other income (e.g. shipping charged)` : ""}${pl.totalMarketing ? ` · after ${formatMYR(pl.totalMarketing)} marketing` : ""}`} href={`/accounting/statements?${qs}`} />
              <KpiCard label="Operating expenses" value={formatMYR(pl.totalOperatingExpenses)} current={pl.totalOperatingExpenses} previous={plPrev.totalOperatingExpenses} upIsGood={false} compareLabel={compareLabel} href={`/accounting/expenses?${qs}`} />
            </>
          )}
          {spend !== null && mktPrev && <KpiCard label="Marketing spend" value={formatMYR(spend)} current={spend} previous={mktPrev.ledgerSpend} upIsGood={false} compareLabel={compareLabel} href="/marketing" />}
          {s && sp && <KpiCard label="New customers" value={formatNumber(s.newCustomers)} current={s.newCustomers} previous={sp.newCustomers} compareLabel={compareLabel} hint={`${formatNumber(s.returningCustomers)} returning`} />}
          {inv && (
            <KpiCard
              label="Inventory value at cost"
              value={formatMYR(inv.value)}
              hint={`${formatNumber(inv.onHand)} units on hand${inv.unitsWithoutCost ? ` · ${formatNumber(inv.unitsWithoutCost)} without cost excluded` : ""}`}
              href="/inventory"
            />
          )}
        </div>
      ) : null}

      {s && (s.linesMissingCost > 0 || (coverage && coverage.unpostedOrders > 0) || s.gatewayFeesEstimated > 0) && (
        <div className="mt-4">
          <Notice tone="caution" title="Data gaps affecting this period">
            <ul className="list-disc space-y-0.5 pl-4">
              {s.linesMissingCost > 0 && <li>{formatNumber(s.unitsMissingCost)} units sold have no cost price, so gross profit excludes them. Add costs in Products.</li>}
              {coverage && coverage.unpostedOrders > 0 && <li>{formatNumber(coverage.unpostedOrders)} orders are not yet posted to the ledger, so profit figures may be incomplete.</li>}
              {s.gatewayFeesEstimated > 0 && <li>{formatMYR(s.gatewayFeesEstimated)} of payment gateway fees are estimates from Settings, not actual fees.</li>}
            </ul>
          </Notice>
        </div>
      )}

      <div className="mt-6 grid gap-4 xl:grid-cols-3">
        {sales && (
          <Card className="xl:col-span-2">
            <CardHeader title="Net sales trend" description={`By ${grainFor(period)} · ${formatPeriod(period)} against ${formatPeriod(prev)}`} />
            <CardBody>
              {trend.length ? <TrendChart data={trend} currentLabel={formatPeriod(period)} previousLabel={formatPeriod(prev)} /> : <p className="text-[12.5px] text-mist">No sales in this period.</p>}
              <details className="mt-3 text-[12px]">
                <summary className="cursor-pointer text-graphite">Show as table</summary>
                <Table className="mt-2">
                  <thead>
                    <tr>
                      <th>Period</th>
                      <th className="r">Net sales</th>
                      <th className="r">Previous</th>
                      <th className="r">Orders</th>
                    </tr>
                  </thead>
                  <tbody>
                    {series?.map((pt, i) => (
                      <tr key={pt.bucket}>
                        <td>{pt.bucket}</td>
                        <td className="r">{formatMYR(pt.netSales)}</td>
                        <td className="r">{seriesPrev?.[i] ? formatMYR(seriesPrev[i].netSales) : "—"}</td>
                        <td className="r">{formatNumber(pt.orders)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </details>
            </CardBody>
          </Card>
        )}

        {sellers && (
          <>
            <Card>
              <CardHeader title="Best sellers" description="By net sales" actions={<LinkButton href={`/products?${qs}&period=custom`} size="sm" variant="ghost">All products</LinkButton>} />
              <CardBody>
                <BarList items={sellers.best.map((r) => ({ label: r.label, value: r.netSales, href: `/products/${r.productId}`, sub: `${formatNumber(r.units)} units${fin && r.grossMargin !== null ? ` · margin ${formatPct(r.grossMargin)}` : ""}` }))} format={formatMYR} />
              </CardBody>
            </Card>
            <Card>
              <CardHeader title="Slow sellers" description="In stock, fewest units sold" />
              <CardBody className="p-0">
                {sellers.slow.length ? (
                  <Table>
                    <thead>
                      <tr>
                        <th>Product</th>
                        <th className="r">Sold</th>
                        <th className="r">On hand</th>
                      </tr>
                    </thead>
                    <tbody>
                      {sellers.slow.map((r) => (
                        <tr key={r.productId}>
                          <td><Link href={`/products/${r.productId}`} className="hover:underline">{r.label}</Link></td>
                          <td className="r">{formatNumber(r.units)}</td>
                          <td className="r">{formatNumber(r.onHand)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                ) : (
                  <p className="p-5 text-[12.5px] text-mist">No stocked products.</p>
                )}
              </CardBody>
            </Card>
          </>
        )}

        <Card>
          <CardHeader title="Low stock alerts" description="Available at or below reorder point" actions={<LinkButton href="/inventory?view=low" size="sm" variant="ghost">All</LinkButton>} />
          <CardBody className="p-0">
            {low.length ? (
              <Table>
                <thead>
                  <tr>
                    <th>Variant</th>
                    <th className="r">Available</th>
                    <th className="r">Reorder at</th>
                  </tr>
                </thead>
                <tbody>
                  {low.map((r) => (
                    <tr key={r.variantId}>
                      <td>
                        <div className="text-ink">{r.product}</div>
                        <div className="text-[11.5px] text-mist">{[r.color, r.size].filter(Boolean).join(" / ") || r.variant}</div>
                      </td>
                      <td className="r">{r.available <= 0 ? <Badge tone="negative">{formatNumber(r.available)}</Badge> : formatNumber(r.available)}</td>
                      <td className="r">{formatNumber(r.reorderPoint)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            ) : (
              <p className="p-5 text-[12.5px] text-mist">Nothing is below its reorder point. Reorder points are set per variant in Products.</p>
            )}
          </CardBody>
        </Card>

        {cust && (
          <Card>
            <CardHeader title="Customers" description={formatPeriod(period)} actions={<LinkButton href="/customers" size="sm" variant="ghost">Customers</LinkButton>} />
            <CardBody className="grid grid-cols-2 gap-4">
              <Stat label="Active customers" value={formatNumber(cust.activeCustomers)} />
              <Stat label="New customers" value={formatNumber(cust.newCustomers)} />
              <Stat label="Repeat purchase rate" value={formatPct(cust.repeatPurchaseRate)} sub="All time, purchasers with 2+ orders" />
              <Stat label="Retention" value={formatPct(cust.retentionRate)} sub="Previous-period buyers who bought again" />
            </CardBody>
          </Card>
        )}

        {social && (
          <Card>
            <CardHeader title="Social media" description={`${formatPeriod(period)} · from Buffer`} actions={<LinkButton href={`/social?${qs}&period=custom`} size="sm" variant="ghost">Analytics</LinkButton>} />
            <CardBody className="grid grid-cols-2 gap-4">
              <Stat label="Posts published" value={formatNumber(social.totals.posts)} />
              <Stat label="Engagements" value={formatNumber(social.totals.engagements)} />
              <Stat label="Reach" value={formatNumber(social.totals.reach)} sub="Where the network reports it" />
              <Stat label="Views" value={formatNumber(social.totals.views)} />
              <p className="col-span-2 text-[11.5px] text-mist">Engagement is not sales. Attributed orders are on the Marketing page.</p>
            </CardBody>
          </Card>
        )}
      </div>
    </>
  );
}
