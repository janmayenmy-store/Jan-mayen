import Link from "next/link";
import { KpiCard } from "@/components/charts/kpi";
import { ExportLinks } from "@/components/export-links";
import { PeriodFilter } from "@/components/forms/filters";
import { Card, CardBody, CardHeader, EmptyState, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { purchaseReport } from "@/lib/services/payables-reports";
import { label } from "@/lib/status";

export const metadata = { title: "Purchase report" };

const ROW_LIMIT = 300;
const dash = <span className="text-mist">—</span>;

export default async function PurchaseReportPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const r = await purchaseReport(period);
  const qs = new URLSearchParams({ period: "custom", from: period.start, to: period.end }).toString();
  const linkSuppliers = can(user.role, "suppliers.view");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath="/purchasing/report" params={params} preset={period.preset ?? "custom"} start={period.start} end={period.end} />
        <ExportLinks href={`/api/purchasing/report/export?${qs}`} />
      </div>

      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="Invoiced (incl. tax)" value={formatMYR(r.totals.total)} hint={`${formatNumber(r.totals.invoices)} supplier invoice(s)`} />
        <KpiCard label="Credit notes" value={formatMYR(r.totals.credits)} />
        <KpiCard label="Net purchases" value={formatMYR(r.totals.net)} />
        <KpiCard label="Goods received" value={formatMYR(r.totals.receivedValue)} hint={`${formatNumber(r.totals.unitsReceived)} unit(s) at landed cost`} />
      </div>

      <Card>
        <CardHeader title="By supplier" description={`${formatPeriod(period)}. Posted supplier invoices by invoice date and credit notes by credit date, in MYR at the rate each was booked. Draft and void documents are left out.`} />
        <CardBody className="p-0">
          {r.suppliers.length === 0 ? (
            <EmptyState title="No purchases in this period" description="No supplier invoices or credit notes were posted with a date in this period." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Supplier</th>
                  <th className="r">Invoices</th>
                  <th className="r">Before tax</th>
                  <th className="r">Tax</th>
                  <th className="r">Invoiced</th>
                  <th className="r">Credit notes</th>
                  <th className="r">Net</th>
                </tr>
              </thead>
              <tbody>
                {r.suppliers.map((s) => (
                  <tr key={s.supplierId}>
                    <td>
                      {linkSuppliers ? (
                        <Link href={`/suppliers/${s.supplierId}`} className="font-medium hover:underline">
                          {s.supplier}
                        </Link>
                      ) : (
                        s.supplier
                      )}
                    </td>
                    <td className="r num">{s.invoices}</td>
                    <td className="r num">{formatMYR(s.subtotal)}</td>
                    <td className="r num">{formatMYR(s.tax)}</td>
                    <td className="r num">{formatMYR(s.total)}</td>
                    <td className="r num">{s.credits ? formatMYR(-s.credits) : dash}</td>
                    <td className="r num font-semibold">{formatMYR(s.net)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td>Total</td>
                  <td className="r num">{r.totals.invoices}</td>
                  <td className="r num">{formatMYR(r.totals.subtotal)}</td>
                  <td className="r num">{formatMYR(r.totals.tax)}</td>
                  <td className="r num">{formatMYR(r.totals.total)}</td>
                  <td className="r num">{r.totals.credits ? formatMYR(-r.totals.credits) : dash}</td>
                  <td className="r num">{formatMYR(r.totals.net)}</td>
                </tr>
              </tfoot>
            </Table>
          )}
        </CardBody>
      </Card>

      {r.invoices.length > 0 && (
        <Card>
          <CardHeader title={`Supplier invoices (${r.invoices.length})`} />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Invoice</th>
                  <th>Supplier ref.</th>
                  <th>Supplier</th>
                  <th>PO / GRN</th>
                  <th className="r">Document total</th>
                  <th className="r">Rate</th>
                  <th className="r">MYR</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {r.invoices.slice(0, ROW_LIMIT).map((i) => (
                  <tr key={i.id}>
                    <td className="whitespace-nowrap">{formatDate(i.date)}</td>
                    <td className="whitespace-nowrap">
                      <Link href={`/purchasing/invoices/${i.id}`} className="font-medium hover:underline">
                        {i.internalNo}
                      </Link>
                    </td>
                    <td>{i.supplierInvoiceNo}</td>
                    <td>{i.supplier}</td>
                    <td className="whitespace-nowrap text-[12.5px] text-graphite">{[i.poNo, i.grnNo].filter(Boolean).join(" · ") || dash}</td>
                    <td className="r num whitespace-nowrap">
                      {i.currency} {i.total.toFixed(2)}
                    </td>
                    <td className="r num">{i.currency === "MYR" ? dash : i.exchangeRate}</td>
                    <td className="r num">{formatMYR(i.totalMyr)}</td>
                    <td className="whitespace-nowrap text-[12.5px] text-graphite">{label(i.status)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            {r.invoices.length > ROW_LIMIT && <p className="border-t border-line px-5 py-3 text-[12.5px] text-graphite">Showing the first {ROW_LIMIT}. The export has every invoice.</p>}
          </CardBody>
        </Card>
      )}

      <Card>
        <CardHeader title="Goods received by product" description="Posted goods received notes dated in the period: units and value at unit cost plus landed cost, by variant." />
        <CardBody className="p-0">
          {r.products.length === 0 ? (
            <EmptyState title="Nothing received in this period" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th>Colour</th>
                  <th>Size</th>
                  <th>SKU</th>
                  <th className="r">Receipts</th>
                  <th className="r">Units</th>
                  <th className="r">Value</th>
                </tr>
              </thead>
              <tbody>
                {r.products.slice(0, ROW_LIMIT).map((x) => (
                  <tr key={`${x.product}:${x.sku ?? ""}:${x.color ?? ""}:${x.size ?? ""}`}>
                    <td>{x.product}</td>
                    <td>{x.color ?? dash}</td>
                    <td>{x.size ?? dash}</td>
                    <td>{x.sku ?? dash}</td>
                    <td className="r num">{x.receipts}</td>
                    <td className="r num">{formatNumber(x.units)}</td>
                    <td className="r num">{formatMYR(x.value)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr className="font-semibold">
                  <td colSpan={5}>Total</td>
                  <td className="r num">{formatNumber(r.totals.unitsReceived)}</td>
                  <td className="r num">{formatMYR(r.totals.receivedValue)}</td>
                </tr>
              </tfoot>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
