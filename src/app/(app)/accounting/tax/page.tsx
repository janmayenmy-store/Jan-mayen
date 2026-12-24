import { Sst02Worksheet } from "@/components/accounting/sst02-worksheet";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { PeriodFilter, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { formatDate, formatPeriod, localDate, parsePeriod } from "@/lib/dates";
import { formatMYR, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { sstSummary } from "@/lib/services/accounting";
import { SstReturnError, sst02Figures, sstRegistration, type Sst02Return } from "@/lib/services/sst-return";
import { NOT_TRACKED, RETURN_KIND_LABEL, pct, type ReturnKind } from "@/lib/sst/sst02";

export const metadata = { title: "SST" };

export default async function TaxPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "last_month");
  const sst = await sstSummary(period);
  const today = localDate();
  const reg = await sstRegistration(today);
  const kind: ReturnKind | undefined = reg.kinds.find((k) => k === params.kind) ?? reg.kinds[0];
  // Default to the period whose return is due next: the latest that has ended.
  const chosen = reg.periods.find((p) => p.start === params.sst02) ?? reg.periods.find((p) => p.end < today) ?? reg.periods[0];
  let ret: Sst02Return | null = null;
  let retError: string | null = null;
  if (kind && chosen) {
    try {
      ret = await sst02Figures(kind, { start: chosen.start, end: chosen.end });
    } catch (err) {
      if (!(err instanceof SstReturnError)) throw err;
      retError = err.message;
    }
  }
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

      <Card id="sst02">
        <CardHeader
          title="SST-02 return"
          description="Laid out by the items of the SST-02 form as amended in 2025. File it in MySST by the due date, even when there is no tax to pay."
          actions={
            reg.periods.length > 0 && (
              <div className="flex flex-wrap gap-2">
                {reg.kinds.length > 1 && <SelectFilter basePath="/accounting/tax" params={params} name="kind" label="Return" options={reg.kinds.map((k) => ({ value: k, label: RETURN_KIND_LABEL[k] }))} />}
                <SelectFilter
                  basePath="/accounting/tax"
                  params={{ ...params, sst02: chosen?.start }}
                  name="sst02"
                  label="Taxable period"
                  options={reg.periods.map((p) => ({ value: p.start, label: `${formatDate(p.start)} – ${formatDate(p.end)}${p.end >= today ? " (in progress)" : ""}` }))}
                />
              </div>
            )
          }
        />
        {!reg.registered ? (
          <CardBody>
            <p className="text-[13px] text-graphite">To prepare SST-02 returns, mark the business as SST-registered in Settings → Business rules, with what it is registered for and the date the registration took effect.</p>
          </CardBody>
        ) : retError || !ret || !chosen ? (
          <CardBody>
            <Notice tone="caution">{retError ?? "No taxable period yet."}</Notice>
          </CardBody>
        ) : (
          <>
            <CardBody className="space-y-4">
              {!reg.registeredFrom && (
                <Notice tone="caution" title="Registration date not set">
                  Periods are shown as two-month periods from the financial year. Set the date the SST registration took effect in Settings → Business rules so the first period starts on it.
                </Notice>
              )}
              <DefinitionList
                items={[
                  { label: "1) Type of return", value: RETURN_KIND_LABEL[ret.kind] },
                  { label: "SST registration no.", value: ret.sstNo ?? <span className="text-caution">Not set (Settings → Company)</span> },
                  { label: "2) Registered person", value: ret.name },
                  { label: "3) Taxable period", value: `${formatPeriod(ret.period)}${ret.first ? " (first period)" : ""}` },
                  {
                    label: "4) Return and payment due",
                    value: (
                      <span className="flex flex-wrap items-center gap-2">
                        {formatDate(ret.due)}
                        {chosen.end >= today ? <Badge>Period in progress</Badge> : ret.due < today ? <Badge tone="negative">Past due if not filed</Badge> : <Badge tone="caution">Due</Badge>}
                      </span>
                    ),
                  },
                ]}
              />
              {ret.review.length > 0 && (
                <Notice tone="caution" title={`${ret.review.length} order${ret.review.length === 1 ? "" : "s"} left out of the figures`}>
                  <ul className="mt-1 space-y-0.5">
                    {ret.review.map((r) => (
                      <li key={`${r.orderId}-${r.tax}`}>
                        {r.orderNumber} ({formatMYR(r.tax)} tax): {r.reason}
                      </li>
                    ))}
                  </ul>
                  Decide with your tax agent where each belongs, and adjust the return.
                </Notice>
              )}
            </CardBody>
            <CardBody className="p-0">
              <Sst02Worksheet figures={ret.figures} exportHref={`/api/accounting/sst/sst02?${new URLSearchParams({ kind: ret.kind, start: ret.period.start, end: ret.period.end })}`} />
            </CardBody>
            <CardBody className="space-y-4 border-t border-line">
              <div>
                <h3 className="mb-2 text-[13px] font-semibold text-ink">Part B1: {ret.kind === "sales_tax" ? "goods sold" : "services provided"}, by Shopify tax line</h3>
                {ret.b1.length === 0 ? (
                  <p className="text-[12.5px] text-mist">No orders charged {RETURN_KIND_LABEL[ret.kind].toLowerCase()} in this period.</p>
                ) : (
                  <Table>
                    <thead>
                      <tr>
                        <th>(6) Description</th>
                        <th>(7) Tariff / service type code</th>
                        <th className="r">{ret.kind === "sales_tax" ? "(8) Value of taxable goods sold" : "(10) Value of taxable service"}</th>
                        <th className="r">Orders</th>
                      </tr>
                    </thead>
                    <tbody>
                      {ret.b1.map((r) => (
                        <tr key={`${r.description}-${r.rate}`}>
                          <td>
                            {r.description} ({pct(r.rate)})
                          </td>
                          <td className="text-mist">Enter in MySST</td>
                          <td className="r num">{formatMYR(r.value)}</td>
                          <td className="r num">{r.orders}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </div>
              <div>
                <h3 className="mb-1 text-[13px] font-semibold text-ink">Not filled by the ERP</h3>
                <ul className="list-disc space-y-0.5 pl-5 text-[12.5px] text-graphite">
                  {NOT_TRACKED.map((p) => (
                    <li key={p.part}>
                      {p.part}: {p.items.join("; ")}
                    </li>
                  ))}
                </ul>
                <p className="mt-2 text-[12px] text-mist">Complete these in MySST; the form asks for 0 where there is nothing to declare.</p>
              </div>
            </CardBody>
          </>
        )}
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
