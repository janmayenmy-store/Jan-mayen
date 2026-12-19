import Link from "next/link";
import { HeroKpi, KpiCard } from "@/components/charts/kpi";
import { MultiColumnChart, TrendChart } from "@/components/charts/charts";
import { PeriodFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Card, CardBody, CardHeader, DefinitionList, EmptyState, PageHeader, Table, hrefWith } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { cn } from "@/lib/cn";
import { formatPeriod, parsePeriod, previousPeriod } from "@/lib/dates";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { grainFor, salesBreakdown, salesSeries, salesSummary } from "@/lib/services/analytics/sales";
import { dimensionsFor, SALES_DEFINITIONS } from "@/lib/services/analytics/views";

export const metadata = { title: "Sales" };

export default async function SalesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("sales.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const prev = previousPeriod(period);
  const fin = can(user.role, "dashboard.financials") || can(user.role, "reports.financial");
  const dims = dimensionsFor(user.role);
  const dim = dims.find((d) => d.id === params.dim) ?? dims[0];
  const grain = grainFor(period);
  const [s, sp, series, seriesPrev, rows, channels] = await Promise.all([
    salesSummary(period),
    salesSummary(prev),
    salesSeries(period, grain),
    salesSeries(prev, grain),
    salesBreakdown(period, dim.id, { limit: 200, order: params.sort === "units" ? "units" : params.sort === "profit" && fin ? "profit" : "net" }),
    salesBreakdown(period, "channel", { limit: 6 }),
  ]);
  const qs = `from=${period.start}&to=${period.end}`;
  const cmp = `vs ${formatPeriod(prev)}`;
  const trend = series.map((pt, i) => ({ date: pt.bucket, value: pt.netSales, previous: seriesPrev[i]?.netSales ?? null }));
  const totalNet = rows.reduce((a, r) => a + r.netSales, 0);

  return (
    <>
      <PageHeader
        title="Sales"
        description={`${formatPeriod(period)} · compared with ${formatPeriod(prev)} · MYR excluding tax`}
        actions={<PeriodFilter basePath="/sales" params={params} preset={period.preset} start={period.start} end={period.end} />}
      />
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <HeroKpi
          className="col-span-2 lg:row-span-2"
          label="Net sales"
          value={formatMYR(s.netSales)}
          current={s.netSales}
          previous={sp.netSales}
          compareLabel={cmp}
          trend={trend.map((t) => t.value)}
          stats={[
            { label: "Orders", value: formatNumber(s.orders), current: s.orders, previous: sp.orders },
            { label: "Units sold", value: formatNumber(s.units), current: s.units, previous: sp.units },
            { label: "Avg. order", value: formatMYR(s.aov), current: s.aov, previous: sp.aov },
          ]}
        />
        {fin ? (
          <KpiCard label="Gross profit" value={formatMYR(s.grossProfit)} current={s.grossProfit} previous={sp.grossProfit} compareLabel={cmp} hint={`Margin ${formatPct(s.grossMargin)}`} />
        ) : (
          <KpiCard label="Units returned" value={formatNumber(s.unitsReturned)} current={s.unitsReturned} previous={sp.unitsReturned} upIsGood={false} compareLabel={cmp} />
        )}
        <KpiCard label="Discounts" value={formatMYR(s.discounts)} current={s.discounts} previous={sp.discounts} upIsGood={false} compareLabel={cmp} hint={s.grossSales ? `${formatPct(s.discounts / s.grossSales)} of gross` : undefined} />
        <KpiCard label="Returns" value={formatMYR(s.returns)} current={s.returns} previous={sp.returns} upIsGood={false} compareLabel={cmp} hint={`${formatNumber(s.unitsReturned)} unit${s.unitsReturned === 1 ? "" : "s"} returned`} />
        <KpiCard label="Customers" value={formatNumber(s.customers)} current={s.customers} previous={sp.customers} compareLabel={cmp} hint={`${formatNumber(s.newCustomers)} new · ${formatNumber(s.returningCustomers)} returning`} />
      </div>

      <div className="mt-4 grid gap-4 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Net sales" description={`By ${grain}`} />
          <CardBody>
            <TrendChart data={trend} currentLabel={formatPeriod(period)} previousLabel={formatPeriod(prev)} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Sales statement" description="How the period's sales add up" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Gross sales", value: formatMYR(s.grossSales) },
                { label: "− Discounts", value: formatMYR(s.discounts) },
                { label: "− Returns", value: formatMYR(s.returns) },
                { label: "= Net sales", value: <strong className="font-medium">{formatMYR(s.netSales)}</strong> },
                { label: "+ Shipping charged", value: formatMYR(s.shippingIncome) },
                { label: "+ Taxes collected", value: formatMYR(s.taxes) },
                { label: "= Total sales", value: formatMYR(s.totalSales) },
                ...(fin
                  ? [
                      { label: "Cost of goods sold", value: formatMYR(s.cogs) },
                      { label: "Gross profit", value: `${formatMYR(s.grossProfit)} (${formatPct(s.grossMargin)})` },
                    ]
                  : []),
                { label: "Refunds issued", value: formatNumber(s.refunds) },
              ]}
            />
            {fin && s.unitsMissingCost > 0 && <p className="mt-3 text-[11.5px] text-caution">{formatNumber(s.unitsMissingCost)} units have no cost and are excluded from COGS.</p>}
          </CardBody>
        </Card>
      </div>

      {channels.length > 1 && (
        <Card className="mt-4">
          <CardHeader title="Net sales by channel" />
          <CardBody>
            <MultiColumnChart data={channels.map((c) => ({ label: c.label, net: c.netSales, ...(fin ? { gp: c.grossProfit } : {}) }))} series={[{ key: "net", label: "Net sales" }, ...(fin ? [{ key: "gp", label: "Gross profit" }] : [])]} fmt="myr" height={220} />
          </CardBody>
        </Card>
      )}

      <Card className="mt-4">
        <CardHeader
          title={`Sales by ${dim.label.toLowerCase()}`}
          description={dim.id === "discount_code" ? "Orders using two codes appear under both, so rows can add up to more than the total." : "Returns are attributed to the line or order they refund, on the refund date."}
          actions={<ExportLinks href={`/api/sales/export?dim=${dim.id}&${qs}`} />}
        />
        <div className="no-print flex flex-wrap gap-2 px-6 pb-3 pt-1">
          {dims.map((d) => (
            <Link key={d.id} href={hrefWith("/sales", params, { dim: d.id })} className={cn("rounded-full px-3.5 py-1.5 text-[12.5px] font-semibold transition-colors", d.id === dim.id ? "bg-ink text-white" : "bg-white text-graphite hover:text-ink")}>
              {d.label}
            </Link>
          ))}
        </div>
        <CardBody className="overflow-x-auto p-0">
          {rows.length === 0 ? (
            <EmptyState title="No sales in this period" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>{dim.label}</th>
                  <th className="r">
                    <Link href={hrefWith("/sales", params, { sort: null })}>Orders</Link>
                  </th>
                  <th className="r">
                    <Link href={hrefWith("/sales", params, { sort: "units" })}>Units</Link>
                  </th>
                  <th className="r">Gross</th>
                  <th className="r">Discounts</th>
                  <th className="r">Returns</th>
                  <th className="r">
                    <Link href={hrefWith("/sales", params, { sort: null })}>Net sales</Link>
                  </th>
                  <th className="r">Share</th>
                  {fin && (
                    <>
                      <th className="r">
                        <Link href={hrefWith("/sales", params, { sort: "profit" })}>Gross profit</Link>
                      </th>
                      <th className="r">Margin</th>
                    </>
                  )}
                  <th className="r">Disc. rate</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.key ?? r.label}>
                    <td>{dim.id === "product" && r.key ? <Link href={`/products/${r.key}`} className="hover:underline">{r.label}</Link> : dim.id === "customer" && r.key ? <Link href={`/customers/${r.key}`} className="hover:underline">{r.label}</Link> : r.label}</td>
                    <td className="r">{formatNumber(r.orders)}</td>
                    <td className="r">{formatNumber(r.units)}</td>
                    <td className="r">{formatMYR(r.grossSales)}</td>
                    <td className="r">{formatMYR(r.discounts)}</td>
                    <td className="r">{formatMYR(r.returns)}</td>
                    <td className="r">{formatMYR(r.netSales)}</td>
                    <td className="r">{formatPct(totalNet ? r.netSales / totalNet : null)}</td>
                    {fin && (
                      <>
                        <td className="r">{formatMYR(r.grossProfit)}</td>
                        <td className="r">{formatPct(r.grossMargin)}</td>
                      </>
                    )}
                    <td className="r">{formatPct(r.discountRate)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <ul className="mt-4 space-y-0.5 text-[11.5px] text-mist">
        {SALES_DEFINITIONS.map((d) => (
          <li key={d}>{d}</li>
        ))}
      </ul>
    </>
  );
}
