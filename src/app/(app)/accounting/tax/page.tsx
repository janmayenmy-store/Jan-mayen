import Link from "next/link";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { EntityForm } from "@/components/forms/entity-form";
import { PeriodFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, Notice, Table, type Tone } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime, formatPeriod, localDate, parsePeriod } from "@/lib/dates";
import { formatMYR, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { sstSummary } from "@/lib/services/accounting";
import { listEinvoices } from "@/lib/services/accounting-queries";

export const metadata = { title: "SST & e-Invoice" };

const STATUS_TONE: Record<string, Tone> = { draft: "caution", ready: "info", submitted: "info", validated: "positive", rejected: "negative" };
const DOC_TYPE: Record<string, string> = { consolidated_invoice: "Consolidated (B2C)", invoice: "Invoice", credit_note: "Credit note", self_billed: "Self-billed" };

export default async function TaxPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "last_month");
  const [sst, docs, company] = await Promise.all([sstSummary(period), listEinvoices(), getSettings("company")]);
  const manage = can(user.role, "accounting.manage");
  const missing = [!company.tin && "TIN", !company.registrationNo && "registration no.", !company.msicCode && "MSIC code", !company.address && "address"].filter(Boolean) as string[];
  const today = localDate();
  const months = Array.from({ length: 13 }, (_, i) => {
    const [y, m] = today.split("-").map(Number);
    const d = new Date(Date.UTC(y, m - 1 - i, 1));
    const v = d.toISOString().slice(0, 7);
    return { value: v, label: new Intl.DateTimeFormat("en-MY", { month: "long", year: "numeric", timeZone: "UTC" }).format(d) + (i === 0 ? " (in progress)" : "") };
  });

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

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader
            title="LHDN e-Invoice documents"
            description="Prepared in the MyInvois structure and stored here. Submission to MyInvois is not performed by the ERP: it needs the company's own MyInvois onboarding (taxpayer credentials and a digital certificate). Download the JSON for your e-Invoice provider or accountant."
          />
          <CardBody className="p-0">
            {docs.length === 0 ? (
              <EmptyState title="None prepared yet" description="Prepare the monthly consolidated e-Invoice for B2C sales, or an individual e-Invoice from an order whose customer has a TIN." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Document</th>
                    <th>Covers</th>
                    <th className="r">Excl. tax</th>
                    <th className="r">Tax</th>
                    <th>Status</th>
                    <th aria-label="Download" />
                  </tr>
                </thead>
                <tbody>
                  {docs.map((d) => (
                    <tr key={d.id}>
                      <td>
                        <span className="font-semibold">{DOC_TYPE[d.documentType] ?? d.documentType}</span>
                        <div className="text-[11.5px] text-mist">Prepared {formatDateTime(d.createdAt)}</div>
                      </td>
                      <td>
                        {d.periodStart && d.periodEnd ? (
                          `${formatDate(d.periodStart)} – ${formatDate(d.periodEnd)}`
                        ) : d.sourceType === "order" && d.sourceId ? (
                          <Link href={`/orders/${d.sourceId}`} className="hover:underline">
                            Order {d.orderNumber ?? d.sourceId.slice(0, 8)}
                          </Link>
                        ) : (
                          "—"
                        )}
                        <div className="text-[11.5px] text-mist">
                          {d.lines} line{d.lines === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td className="r num">{formatMYR(d.totalExcludingTax)}</td>
                      <td className="r num">{formatMYR(d.totalTax)}</td>
                      <td>
                        <Badge tone={STATUS_TONE[d.status] ?? "neutral"}>{d.status}</Badge>
                        {d.error && <div className="mt-1 max-w-[220px] text-[11.5px] text-caution">{d.error}</div>}
                      </td>
                      <td className="r">
                        <a href={`/api/accounting/einvoices/${d.id}`} className="text-[12.5px] font-semibold hover:underline">
                          JSON
                        </a>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <div className="space-y-6">
          {manage && (
            <Card>
              <CardHeader title="Prepare consolidated e-Invoice" description="One document per month for orders whose buyer did not request an individual e-Invoice (buyer: General Public). Preparing a month again replaces its draft." />
              <CardBody>
                <EntityForm
                  url="/api/accounting/einvoices"
                  submitLabel="Prepare"
                  columns={1}
                  extra={{ type: "consolidated" }}
                  initial={{ month: months[1].value }}
                  fields={[{ name: "month", label: "Month", type: "select", required: true, options: months }]}
                />
              </CardBody>
            </Card>
          )}
          <Card>
            <CardHeader title="Supplier details on e-Invoices" description="From Settings → Company" />
            <CardBody>
              {missing.length > 0 && (
                <div className="mb-4">
                  <Notice tone="caution" title="Incomplete">
                    Add the company {missing.join(", ")} in Settings → Company. Documents stay as drafts until then.
                  </Notice>
                </div>
              )}
              <DefinitionList
                items={[
                  { label: "Legal name", value: company.legalName },
                  { label: "TIN", value: company.tin || <span className="text-caution">Missing</span> },
                  { label: "Registration no.", value: company.registrationNo || <span className="text-caution">Missing</span> },
                  { label: "SST no.", value: company.sstNo || "Not registered" },
                  { label: "MSIC code", value: company.msicCode || <span className="text-caution">Missing</span> },
                ]}
              />
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
