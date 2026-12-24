import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { PeriodFilter } from "@/components/forms/filters";
import { Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { sstSummary } from "@/lib/services/accounting";

export const metadata = { title: "SST" };

export default async function TaxPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "last_month");
  const sst = await sstSummary(period);
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath="/accounting/tax" params={params} preset={period.preset} start={period.start} end={period.end} />
        <ExportLinks href={`/api/accounting/sst/export?${new URLSearchParams({ period: "custom", from: period.start, to: period.end })}`} label="Export SST" />
      </div>

      <Notice tone={sst.sstRegistered ? "info" : "neutral"} title={sst.sstRegistered ? `SST-registered${sst.sstNo ? ` · ${sst.sstNo}` : ""}` : "Not SST-registered"}>
        {sst.note}
      </Notice>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Tax charged on sales" value={formatMYR(sst.taxCollected)} hint={formatPeriod(period)} />
        <KpiCard label="Tax refunded" value={formatMYR(sst.taxRefunded)} hint="On refunds made in the period" />
        <KpiCard label="Net tax" value={formatMYR(sst.netTax)} hint="Charged less refunded" />
        <KpiCard label="Net sales with tax charged" value={formatMYR(sst.taxedSales)} hint={`of ${formatMYR(sst.netSales)} net sales (${formatPct(sst.netSales ? sst.taxedSales / sst.netSales : null)})`} />
      </div>

      <Card>
        <CardHeader title="Tax by Shopify tax line" description="As charged by Shopify at checkout. The ERP does not recalculate tax." />
        <CardBody className="p-0">
          {sst.lines.length === 0 ? (
            <EmptyState title="No tax charged in this period" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Tax line</th>
                  <th className="r">Rate</th>
                  <th className="r">Orders</th>
                  <th className="r">Tax</th>
                </tr>
              </thead>
              <tbody>
                {sst.lines.map((l) => (
                  <tr key={`${l.title}-${l.rate}`}>
                    <td>{l.title}</td>
                    <td className="r num">{l.rate === null ? "—" : formatPct(l.rate)}</td>
                    <td className="r num">{l.orders}</td>
                    <td className="r num">{formatMYR(l.tax)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="LHDN e-Invoices"
          description="Consolidated and individual e-Invoices for Shopify sales, refund notes and self-billed e-Invoices are prepared, checked and submitted under Accounting → e-Invoices."
          actions={<LinkButton href="/accounting/einvoices">Open e-Invoices</LinkButton>}
        />
      </Card>
    </div>
  );
}
