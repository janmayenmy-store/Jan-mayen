import Link from "next/link";
import { ClipboardList, FileText, PackageCheck, Receipt } from "lucide-react";
import { KpiCard, TileStat } from "@/components/charts/kpi";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { label } from "@/lib/status";
import { payablesAgeing } from "@/lib/services/purchasing";
import { goodsReceivedNotInvoiced, listOrders, purchasingOverview, uninvoicedReceipts } from "@/lib/services/purchasing-queries";
import { poTone } from "./tones";

export const metadata = { title: "Purchasing" };

export default async function PurchasingOverviewPage() {
  const user = await requireUser("purchasing.view");
  const finance = can(user.role, "accounting.view");
  const [o, open, ageing, grni, uninvoiced] = await Promise.all([
    purchasingOverview(),
    listOrders({ status: "open" }),
    finance ? payablesAgeing() : Promise.resolve([]),
    finance ? goodsReceivedNotInvoiced() : Promise.resolve(0),
    finance ? uninvoicedReceipts() : Promise.resolve([]),
  ]);
  const today = localDate();
  const totals = ageing.reduce((a, r) => ({ current: a.current + r.current, d30: a.d30 + r.d30, d60: a.d60 + r.d60, d90: a.d90 + r.d90, over90: a.over90 + r.over90, total: a.total + r.total }), {
    current: 0,
    d30: 0,
    d60: 0,
    d90: 0,
    over90: 0,
    total: 0,
  });

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
        <KpiCard label="On order" value={formatMYR(o.onOrderValue)} hint={`${formatNumber(o.onOrderUnits)} units still to arrive`} href="/purchasing/orders?status=open" />
        <KpiCard label="Open purchase orders" value={o.poOpen} hint={o.poLate ? `${o.poLate} past expected date` : "None late"} href="/purchasing/orders?status=open" />
        {finance && <KpiCard label="Owed to suppliers" value={formatMYR(o.payables)} hint={o.overdue > 0 ? `${formatMYR(o.overdue)} overdue` : "Nothing overdue"} href="/purchasing/invoices?status=open" />}
        {finance && <KpiCard label="Due in 7 days" value={formatMYR(o.due7d)} hint="Posted invoices not yet paid" href="/purchasing/invoices?status=open" />}
      </div>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <TileStat value={o.requisitionsPending} icon={ClipboardList} label="Requisitions to approve" sub="Submitted, waiting for an approver" href="/purchasing/requisitions?status=submitted" />
        <TileStat value={o.poDraft} icon={FileText} label="Draft purchase orders" sub="Need prices confirmed and approval" href="/purchasing/orders?status=draft" />
        <TileStat value={o.grnDraft} icon={PackageCheck} label="Receipts to post" sub="Stock and cost update when posted" href="/purchasing/receipts?status=draft" />
        <TileStat value={o.invoicesDraft} icon={Receipt} label="Draft supplier invoices" sub="Post to record the payable" href="/purchasing/invoices?status=draft" />
      </div>

      <Card>
        <CardHeader
          title="Open purchase orders"
          description="Approved or sent orders with units still to receive."
          actions={can(user.role, "purchasing.manage") && <LinkButton href="/purchasing/orders/new" variant="primary">New purchase order</LinkButton>}
        />
        <CardBody className="p-0">
          {open.length === 0 ? (
            <EmptyState title="Nothing on order" description="Approved purchase orders appear here until every unit is received or the order is closed." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>PO</th>
                  <th>Supplier</th>
                  <th>Expected</th>
                  <th className="r">Received</th>
                  <th className="r">Value (MYR)</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {open.slice(0, 15).map((p) => {
                  const late = p.expected_date && p.expected_date < today;
                  return (
                    <tr key={p.id}>
                      <td>
                        <Link href={`/purchasing/orders/${p.id}`} className="num font-semibold hover:underline">
                          {p.po_no}
                        </Link>
                      </td>
                      <td>{p.supplier}</td>
                      <td className={late ? "num font-semibold text-negative" : "num"}>
                        {formatDate(p.expected_date)}
                        {late && " · late"}
                      </td>
                      <td className="r num">
                        {formatNumber(p.received)} / {formatNumber(p.ordered)}
                      </td>
                      <td className="r num">{formatMYR(p.total_myr)}</td>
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

      {finance && (
        <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
          <Card className="lg:col-span-2">
            <CardHeader title="Payables ageing" description="Outstanding posted supplier invoices by days past due date." />
            <CardBody className="p-0">
              {ageing.length === 0 ? (
                <EmptyState title="Nothing owed" description="Posted, unpaid supplier invoices appear here." />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Supplier</th>
                      <th className="r">Not due</th>
                      <th className="r">1–30</th>
                      <th className="r">31–60</th>
                      <th className="r">61–90</th>
                      <th className="r">90+</th>
                      <th className="r">Total</th>
                    </tr>
                  </thead>
                  <tbody>
                    {ageing.map((r) => (
                      <tr key={r.supplierId}>
                        <td>
                          <Link href={`/purchasing/invoices?status=open&supplier=${r.supplierId}`} className="hover:underline">
                            {r.supplier}
                          </Link>
                        </td>
                        <td className="r num">{r.current ? formatMYR(r.current) : "—"}</td>
                        <td className="r num">{r.d30 ? formatMYR(r.d30) : "—"}</td>
                        <td className="r num">{r.d60 ? formatMYR(r.d60) : "—"}</td>
                        <td className="r num">{r.d90 ? formatMYR(r.d90) : "—"}</td>
                        <td className={r.over90 ? "r num font-semibold text-negative" : "r num"}>{r.over90 ? formatMYR(r.over90) : "—"}</td>
                        <td className="r num font-semibold">{formatMYR(r.total)}</td>
                      </tr>
                    ))}
                    <tr className="font-semibold">
                      <td>Total</td>
                      <td className="r num">{formatMYR(totals.current)}</td>
                      <td className="r num">{formatMYR(totals.d30)}</td>
                      <td className="r num">{formatMYR(totals.d60)}</td>
                      <td className="r num">{formatMYR(totals.d90)}</td>
                      <td className="r num">{formatMYR(totals.over90)}</td>
                      <td className="r num">{formatMYR(totals.total)}</td>
                    </tr>
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Received, not invoiced" description="Account 2100: goods posted into stock that no supplier invoice has cleared yet." />
            <CardBody>
              <div className="num text-[26px] font-bold tracking-tight text-ink">{formatMYR(grni)}</div>
              {uninvoiced.length > 0 ? (
                <ul className="mt-4 space-y-2 text-[12.5px]">
                  {uninvoiced.slice(0, 8).map((g) => (
                    <li key={g.id} className="flex items-center justify-between gap-3">
                      <span>
                        <Link href={`/purchasing/receipts/${g.id}`} className="num font-semibold hover:underline">
                          {g.grn_no}
                        </Link>{" "}
                        <span className="text-mist">· {g.supplier}</span>
                      </span>
                      {can(user.role, "accounting.manage") && (
                        <Link href={`/purchasing/invoices/new?receipt=${g.id}`} className="shrink-0 font-semibold text-ink hover:underline">
                          Invoice
                        </Link>
                      )}
                    </li>
                  ))}
                </ul>
              ) : (
                <p className="mt-3 text-[12.5px] text-mist">Every posted receipt has an invoice.</p>
              )}
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}
