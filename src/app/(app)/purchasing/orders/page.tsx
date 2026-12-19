import Link from "next/link";
import { Plus } from "lucide-react";
import { SearchBox, SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMoney, formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { listOrders, supplierOptions } from "@/lib/services/purchasing-queries";
import { poTone } from "../tones";

export const metadata = { title: "Purchase orders" };

const STATUSES = [{ value: "open", label: "Open (to receive)" }, ...["draft", "approved", "sent", "partially_received", "received", "closed", "cancelled"].map((s) => ({ value: s, label: label(s) }))];

export default async function OrdersPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("purchasing.view");
  const params = await readParams(searchParams);
  const [rows, suppliers] = await Promise.all([listOrders({ status: params.status, supplierId: params.supplier, q: params.q }), supplierOptions(false)]);
  const today = localDate();
  return (
    <>
      <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <SearchBox basePath="/purchasing/orders" params={params} placeholder="PO number or supplier" />
          <SelectFilter basePath="/purchasing/orders" params={params} name="status" label="All statuses" options={STATUSES} />
          <SelectFilter basePath="/purchasing/orders" params={params} name="supplier" label="All suppliers" options={suppliers.map((s) => ({ value: s.value, label: s.label }))} />
        </div>
        {can(user.role, "purchasing.manage") && (
          <LinkButton href="/purchasing/orders/new" variant="primary">
            <Plus size={15} aria-hidden /> New purchase order
          </LinkButton>
        )}
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No purchase orders" description={params.q || params.status || params.supplier ? "Nothing matches these filters." : "Create one directly, or convert an approved requisition."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Supplier</th>
                  <th>Ordered</th>
                  <th>Expected</th>
                  <th className="r">Received</th>
                  <th className="r">Total</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => {
                  const open = ["approved", "sent", "partially_received"].includes(p.status);
                  const late = open && p.expected_date && p.expected_date < today;
                  return (
                    <tr key={p.id}>
                      <td>
                        <Link href={`/purchasing/orders/${p.id}`} className="num font-semibold hover:underline">
                          {p.po_no}
                        </Link>
                      </td>
                      <td>{p.supplier}</td>
                      <td className="num">{formatDate(p.order_date)}</td>
                      <td className={late ? "num font-semibold text-negative" : "num"}>
                        {formatDate(p.expected_date)}
                        {late && " · late"}
                      </td>
                      <td className="r num">
                        {formatNumber(p.received)} / {formatNumber(p.ordered)}
                      </td>
                      <td className="r num">
                        {formatMYR(p.total_myr)}
                        {p.currency !== "MYR" && (
                          <div className="text-[11.5px] text-mist">
                            {formatMoney(p.total, p.currency)}
                          </div>
                        )}
                      </td>
                      <td>
                        <Badge tone={poTone(p.status)}>{label(p.status)}</Badge>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </>
  );
}
