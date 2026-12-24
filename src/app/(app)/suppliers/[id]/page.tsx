import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeft, Pencil } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { codeName } from "@/lib/einvoice/codes";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, LinkButton, Stat, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatPct } from "@/lib/money";
import { label } from "@/lib/status";
import { supplierPerformance } from "@/lib/services/purchasing";
import { listInvoices, listOrders, listPayments } from "@/lib/services/purchasing-queries";
import { invoiceTone, poTone } from "../../purchasing/tones";

export const metadata = { title: "Supplier" };

export default async function SupplierPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("suppliers.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [s] = await db().select().from(schema.suppliers).where(eq(schema.suppliers.id, id)).limit(1);
  if (!s) notFound();
  const purchasing = can(user.role, "purchasing.view");
  const finance = can(user.role, "accounting.view");
  const [wht] = s.withholdingCodeId ? await db().select().from(schema.withholdingTaxCodes).where(eq(schema.withholdingTaxCodes.id, s.withholdingCodeId)).limit(1) : [];
  const [[perf], orders, invoices, payments] = await Promise.all([
    supplierPerformance(id),
    purchasing ? listOrders({ supplierId: id }) : Promise.resolve([]),
    purchasing || finance ? listInvoices({ supplierId: id }) : Promise.resolve([]),
    finance ? listPayments({ supplierId: id }) : Promise.resolve([]),
  ]);
  const manage = can(user.role, "suppliers.manage");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/suppliers" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Suppliers
          </Link>
          <h1 className="flex flex-wrap items-center gap-3 text-[28px] font-bold tracking-tight text-ink">
            {s.name} <span className="num text-[15px] font-semibold text-mist">{s.code}</span>
            {!s.isActive && <Badge>Inactive</Badge>}
          </h1>
        </div>
        {manage && (
          <div className="flex flex-wrap gap-2">
            <LinkButton href={`/suppliers/${id}/edit`}>
              <Pencil size={14} aria-hidden /> Edit
            </LinkButton>
            <ActionButton url={`/api/suppliers/${id}`} body={{ action: s.isActive ? "deactivate" : "activate" }} variant="ghost" confirm={s.isActive ? `Deactivate ${s.name}? It will no longer be offered on new orders.` : undefined}>
              {s.isActive ? "Deactivate" : "Reactivate"}
            </ActionButton>
            {can(user.role, "purchasing.manage") && s.isActive && (
              <LinkButton href={`/purchasing/orders/new?supplier=${id}`} variant="primary">
                New purchase order
              </LinkButton>
            )}
          </div>
        )}
      </div>

      {perf && (purchasing || finance) && (
        <Card>
          <CardBody className="grid gap-5 sm:grid-cols-3 lg:grid-cols-6">
            <Stat label="Purchase orders" value={perf.orders} />
            <Stat label="Spend (invoiced)" value={formatMYR(perf.spend)} />
            <Stat label="Owed" value={formatMYR(perf.openPayables)} sub={perf.overdue > 0 ? `${formatMYR(perf.overdue)} overdue` : "None overdue"} />
            <Stat label="On time" value={perf.onTimeRate == null ? "—" : formatPct(perf.onTimeRate, 0)} sub="First receipt by expected date" />
            <Stat label="Fill rate" value={perf.fillRate == null ? "—" : formatPct(perf.fillRate, 0)} sub="Received ÷ ordered" />
            <Stat label="Lead time" value={perf.avgLeadDays == null ? "—" : `${perf.avgLeadDays} days`} sub={`${s.defaultLeadTimeDays} days on record`} />
          </CardBody>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Details" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Contact", value: s.contactName },
                { label: "Email", value: s.email ? <a href={`mailto:${s.email}`} className="hover:underline">{s.email}</a> : null },
                { label: "Phone", value: s.phone },
                { label: "Country", value: s.country },
                { label: "Address", value: s.address ? <span className="whitespace-pre-line">{s.address}</span> : null },
                { label: "Currency", value: s.currency },
                { label: "Payment terms", value: `${s.paymentTermsDays} days` },
                { label: "Lead time", value: `${s.defaultLeadTimeDays} days` },
              ]}
            />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Registration & bank" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "SSM registration", value: s.businessRegNo },
                { label: "TIN", value: s.taxId },
                { label: "SST no.", value: s.sstNo },
                { label: "Withholding tax", value: wht ? `${wht.code} · ${Number(wht.ratePct)}% (${wht.form})${wht.active ? "" : ", no longer in use"}` : "None usually" },
                { label: "e-Invoice", value: s.selfBilledClassification ? `Self-billed by JAN MAYEN (${s.selfBilledClassification} ${codeName("classifications", s.selfBilledClassification) ?? ""})` : "Issues its own" },
                ...(finance || manage ? [{ label: "Bank", value: s.bankName }, { label: "Account name", value: s.bankAccountName }, { label: "Account no.", value: s.bankAccountNo }] : []),
              ]}
            />
            {s.notes && <p className="mt-4 whitespace-pre-line text-[12.5px] text-graphite">{s.notes}</p>}
          </CardBody>
        </Card>
      </div>

      {purchasing && (
        <Card>
          <CardHeader title="Purchase orders" />
          <CardBody className="p-0">
            {orders.length === 0 ? (
              <EmptyState title="No purchase orders yet" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>PO</th>
                    <th>Ordered</th>
                    <th>Expected</th>
                    <th className="r">Units</th>
                    <th className="r">Value</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {orders.slice(0, 20).map((o) => (
                    <tr key={o.id}>
                      <td>
                        <Link href={`/purchasing/orders/${o.id}`} className="num font-semibold hover:underline">
                          {o.po_no}
                        </Link>
                      </td>
                      <td className="num">{formatDate(o.order_date)}</td>
                      <td className="num">{formatDate(o.expected_date)}</td>
                      <td className="r num">
                        {o.received}/{o.ordered}
                      </td>
                      <td className="r num">{formatMYR(o.total_myr)}</td>
                      <td>
                        <Badge tone={poTone(o.status)}>{label(o.status)}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      )}

      {(purchasing || finance) && invoices.length > 0 && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="Invoices" />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Invoice</th>
                    <th>Due</th>
                    <th className="r">Total</th>
                    <th className="r">Outstanding</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {invoices.slice(0, 20).map((i) => (
                    <tr key={i.id}>
                      <td>
                        <Link href={`/purchasing/invoices/${i.id}`} className="font-semibold hover:underline">
                          {i.supplier_invoice_no}
                        </Link>
                        <div className="num text-[11.5px] text-mist">{i.internal_no}</div>
                      </td>
                      <td className="num">{formatDate(i.due_date)}</td>
                      <td className="r num">{formatMYR(i.total_myr)}</td>
                      <td className="r num">{["posted", "partially_paid"].includes(i.status) ? formatMYR(Number(i.total_myr) - Number(i.amount_paid_myr)) : "—"}</td>
                      <td>
                        <Badge tone={invoiceTone(i.status, i.due_date)}>{label(i.status)}</Badge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          </Card>
          {finance && (
            <Card>
              <CardHeader title="Payments" />
              <CardBody className="p-0">
                {payments.length === 0 ? (
                  <EmptyState title="No payments yet" />
                ) : (
                  <Table>
                    <thead>
                      <tr>
                        <th>Payment</th>
                        <th>Date</th>
                        <th>Invoices</th>
                        <th className="r">Amount</th>
                      </tr>
                    </thead>
                    <tbody>
                      {payments.slice(0, 20).map((p) => (
                        <tr key={p.id}>
                          <td className="num">{p.payment_no}</td>
                          <td className="num">{formatDate(p.payment_date)}</td>
                          <td className="text-[12.5px]">{p.invoices ?? <span className="text-mist">Unallocated</span>}</td>
                          <td className="r num">{formatMYR(p.amount_myr)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </CardBody>
            </Card>
          )}
        </div>
      )}
    </div>
  );
}
