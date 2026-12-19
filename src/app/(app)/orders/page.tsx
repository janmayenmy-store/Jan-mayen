import Link from "next/link";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, EmptyState, PageHeader, Pagination, Table } from "@/components/ui";
import { financialTone, fulfilmentTone, label } from "@/lib/status";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime, parsePeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { listOrders } from "@/lib/services/orders";

export const metadata = { title: "Orders" };
const PAGE = 50;

export default async function OrdersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("orders.view");
  const params = await readParams(searchParams);
  const page = pageNumber(params);
  const pii = can(user.role, "customers.pii");
  const period = params.period ? parsePeriod(params, "30d") : null;
  const filters = { q: params.q, financial: params.financial, fulfillment: params.fulfillment, excluded: (params.excluded as "only" | "include" | undefined) ?? "hide", period, pii } as const;
  const { rows, total } = await listOrders(filters, { limit: PAGE, offset: (page - 1) * PAGE });
  const exportQs = new URLSearchParams(Object.entries({ q: params.q, financial: params.financial, fulfillment: params.fulfillment, excluded: params.excluded, from: period?.start, to: period?.end }).filter(([, v]) => v) as [string, string][]).toString();

  return (
    <>
      <PageHeader title="Orders" description="All orders synced from Shopify. Shopify stays the system of record for orders; the ERP adds costs, profit and posting." actions={<ExportLinks href={`/api/orders/export?${exportQs}`} />} />
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox basePath="/orders" params={params} placeholder={pii ? "Order no., customer or email" : "Order number"} />
        <SelectFilter
          basePath="/orders"
          params={params}
          name="financial"
          label="Payment"
          options={["PAID", "PENDING", "AUTHORIZED", "PARTIALLY_PAID", "PARTIALLY_REFUNDED", "REFUNDED", "VOIDED"].map((v) => ({ value: v, label: label(v) }))}
        />
        <SelectFilter basePath="/orders" params={params} name="fulfillment" label="Fulfilment" options={[{ value: "unfulfilled", label: "Awaiting fulfilment" }, { value: "fulfilled", label: "Fulfilled" }, { value: "cancelled", label: "Cancelled" }]} />
        <SelectFilter basePath="/orders" params={params} name="excluded" label="Reporting" options={[{ value: "include", label: "Include excluded" }, { value: "only", label: "Only excluded" }]} />
        <PeriodFilter basePath="/orders" params={params} preset={period?.preset ?? "custom"} start={period?.start ?? ""} end={period?.end ?? ""} />
      </div>
      <Card>
        <CardBody className="overflow-x-auto p-0">
          {rows.length === 0 ? (
            <EmptyState title="No orders" description="Orders appear here after the Shopify sync." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Order</th>
                  <th>Date</th>
                  {pii && <th>Customer</th>}
                  <th>Payment</th>
                  <th>Fulfilment</th>
                  <th className="r">Total</th>
                  <th className="r">Sales after disc.</th>
                  <th className="r">Refunded</th>
                  <th>Source</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((o) => (
                  <tr key={o.id}>
                    <td className="whitespace-nowrap">
                      <Link href={`/orders/${o.id}`} className="font-medium hover:underline">
                        {o.orderNumber}
                      </Link>
                      {o.isExcluded && (
                        <div>
                          <Badge tone="caution">Excluded</Badge>
                        </div>
                      )}
                    </td>
                    <td className="whitespace-nowrap">{formatDateTime(o.processedAt)}</td>
                    {pii && <td>{o.customerName ?? <span className="text-mist">Guest</span>}</td>}
                    <td>{o.cancelledAt ? <Badge tone="negative">Cancelled</Badge> : <Badge tone={financialTone(o.financialStatus)}>{label(o.financialStatus)}</Badge>}</td>
                    <td>
                      <Badge tone={fulfilmentTone(o.fulfillmentStatus)}>{label(o.fulfillmentStatus ?? "UNFULFILLED")}</Badge>
                    </td>
                    <td className="r">{formatMYR(o.totalPrice)}</td>
                    <td className="r">{formatMYR(o.netSales)}</td>
                    <td className="r">{Number(o.totalRefunded) ? formatMYR(o.totalRefunded) : "—"}</td>
                    <td className="text-[12px] text-graphite">{[o.utmSource, o.discountCodes.join(" ")].filter(Boolean).join(" · ") || o.channel.replace(/_/g, " ")}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <Pagination base="/orders" params={params} page={page} pageSize={PAGE} total={total} />
        </CardBody>
      </Card>
    </>
  );
}
