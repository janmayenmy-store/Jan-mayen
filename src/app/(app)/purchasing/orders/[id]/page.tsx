import { db } from "@/lib/db";
import { PREPARING_ACTIONS, preparedBy } from "@/lib/services/segregation";
import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft, FileDown, Pencil } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, buttonClass, Card, CardBody, CardHeader, DefinitionList, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime, localDate } from "@/lib/dates";
import { formatMoney, formatMYR, formatNumber } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { orderDetail, supplierOptions, warehouseOptions } from "@/lib/services/purchasing-queries";
import { grnTone, invoiceTone, poTone } from "../../tones";
import { ReceiveForm } from "./receive-form";

export const metadata = { title: "Purchase order" };

export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await orderDetail(id);
  if (!d) notFound();
  const { po, supplier, lines } = d;
  const manage = can(user.role, "purchasing.manage");
  // Whoever created or edited the order does not approve it.
  const prepared = (await preparedBy(db(), "purchase_order", po.id, [...PREPARING_ACTIONS.purchase_order], [po.createdBy])).has(user.id);
  const approver = can(user.role, "purchasing.approve") && !prepared;
  const open = ["approved", "sent", "partially_received"].includes(po.status);
  const receivedAny = lines.some((l) => l.quantityReceived > 0);
  const url = `/api/purchasing/orders/${id}`;
  const subtotal = lines.reduce((a, l) => a + l.quantity * Number(l.unitCost), 0);
  const rate = Number(po.exchangeRate);
  const ordered = lines.reduce((a, l) => a + l.quantity, 0);
  const received = lines.reduce((a, l) => a + l.quantityReceived, 0);
  const missingCost = lines.filter((l) => Number(l.unitCost) <= 0).length;
  const late = open && po.expectedDate && po.expectedDate < localDate();

  const [warehouses, suppliers, inv] = manage && open ? await Promise.all([warehouseOptions(), supplierOptions(), getSettings("inventory")]) : [[], [], null];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/purchasing/orders" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Purchase orders
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            <span className="num">{po.poNo}</span> <Badge tone={poTone(po.status)}>{label(po.status)}</Badge>
            {late && <Badge tone="negative">Late</Badge>}
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            <Link href={`/suppliers/${supplier.id}`} className="font-semibold hover:underline">
              {supplier.name}
            </Link>{" "}
            · ordered {formatDate(po.orderDate)}
            {po.expectedDate && ` · expected ${formatDate(po.expectedDate)}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <a href={`${url}/pdf`} className={buttonClass("secondary")}>
            <FileDown size={14} aria-hidden /> PDF
          </a>
          {manage && po.status === "draft" && (
            <LinkButton href={`/purchasing/orders/${id}/edit`}>
              <Pencil size={14} aria-hidden /> Edit
            </LinkButton>
          )}
          {approver && po.status === "draft" && (
            <ActionButton url={url} body={{ action: "approve" }} variant="primary" confirm={`Approve ${po.poNo} for ${formatMoney(subtotal, po.currency)}?`}>
              Approve
            </ActionButton>
          )}
          {manage && po.status === "approved" && (
            <ActionButton url={url} body={{ action: "send" }} variant="primary">
              Mark as sent
            </ActionButton>
          )}
          {manage && (open || po.status === "received") && receivedAny && (
            <ActionButton url={url} body={{ action: "close" }} variant="ghost" confirm="Close this order? Units not yet received will no longer be expected.">
              Close order
            </ActionButton>
          )}
          {manage && !receivedAny && !["closed", "cancelled"].includes(po.status) && (
            <ActionButton url={url} body={{ action: "cancel" }} variant="danger" confirm={`Cancel ${po.poNo}?`}>
              Cancel
            </ActionButton>
          )}
        </div>
      </div>

      {po.status === "draft" && missingCost > 0 && (
        <Notice tone="caution" title="Unit cost needed">
          {missingCost} line{missingCost === 1 ? " has" : "s have"} no unit cost. Edit the order and enter the supplier&apos;s price before it can be approved.
        </Notice>
      )}
      {po.status === "draft" && missingCost === 0 && !approver && (
        <Notice tone="info">
          {prepared ? "You created or edited this order, so another approver must approve it" : "Waiting for approval"}: a Finance Manager, a Director or the Super Administrator who did not prepare it.
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title="Lines" description={`${formatNumber(received)} of ${formatNumber(ordered)} units received`} />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Product</th>
                  <th className="r">Ordered</th>
                  <th className="r">Received</th>
                  <th className="r">Unit cost</th>
                  <th className="r">Total</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      <Link href={`/products/${l.productId}`} className="hover:underline">
                        {l.label}
                      </Link>
                      <div className="num text-[11.5px] text-mist">
                        {l.sku ?? "No SKU"}
                        {l.description && <span className="font-sans"> · {l.description}</span>}
                      </div>
                    </td>
                    <td className="r num">{formatNumber(l.quantity)}</td>
                    <td className={l.quantityReceived >= l.quantity ? "r num text-positive" : "r num"}>{formatNumber(l.quantityReceived)}</td>
                    <td className={Number(l.unitCost) <= 0 ? "r num text-negative" : "r num"}>{formatMoney(l.unitCost, po.currency)}</td>
                    <td className="r num">{formatMoney(l.quantity * Number(l.unitCost), po.currency)}</td>
                  </tr>
                ))}
                <tr className="font-semibold">
                  <td>Total</td>
                  <td className="r num">{formatNumber(ordered)}</td>
                  <td className="r num">{formatNumber(received)}</td>
                  <td />
                  <td className="r num">
                    {formatMoney(subtotal, po.currency)}
                    {po.currency !== "MYR" && <div className="text-[11.5px] font-normal text-mist">≈ {formatMYR(subtotal * rate)}</div>}
                  </td>
                </tr>
              </tbody>
            </Table>
          </CardBody>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Currency", value: po.currency === "MYR" ? "MYR" : `${po.currency} at ${rate} MYR` },
                  { label: "Payment terms", value: `${supplier.paymentTermsDays} days` },
                  { label: "Created by", value: d.createdByName ? `${d.createdByName}, ${formatDateTime(po.createdAt)}` : formatDateTime(po.createdAt) },
                  { label: "Approved by", value: d.approvedByName ? `${d.approvedByName}, ${formatDateTime(po.approvedAt)}` : null },
                  { label: "Requisition", value: d.requisition ? <Link href={`/purchasing/requisitions/${d.requisition.id}`} className="num hover:underline">{d.requisition.no}</Link> : null },
                  { label: "Note", value: po.note ? <span className="whitespace-pre-line">{po.note}</span> : null },
                ]}
              />
            </CardBody>
          </Card>
          {(d.receipts.length > 0 || d.invoices.length > 0) && (
            <Card>
              <CardHeader title="Receipts & invoices" />
              <CardBody>
                <ul className="space-y-2 text-[13px]">
                  {d.receipts.map((g) => (
                    <li key={g.id} className="flex items-center justify-between gap-3">
                      <span>
                        <Link href={`/purchasing/receipts/${g.id}`} className="num font-semibold hover:underline">
                          {g.grnNo}
                        </Link>{" "}
                        <span className="text-[12px] text-mist">
                          {formatDate(g.receivedDate)} · {g.warehouse}
                        </span>
                      </span>
                      <Badge tone={grnTone(g.status)}>{label(g.status)}</Badge>
                    </li>
                  ))}
                  {d.invoices.map((i) => (
                    <li key={i.id} className="flex items-center justify-between gap-3">
                      <span>
                        <Link href={`/purchasing/invoices/${i.id}`} className="num font-semibold hover:underline">
                          {i.internalNo}
                        </Link>{" "}
                        <span className="text-[12px] text-mist">
                          {i.supplierInvoiceNo} · {formatMYR(i.totalMyr)}
                        </span>
                      </span>
                      <Badge tone={invoiceTone(i.status)}>{label(i.status)}</Badge>
                    </li>
                  ))}
                </ul>
              </CardBody>
            </Card>
          )}
        </div>
      </div>

      {manage && open && inv && (
        <Card>
          <CardHeader title="Receive stock" description="Saves a draft goods receipt. Stock and average cost change only when the receipt is posted." />
          <CardBody>
            <ReceiveForm
              purchaseOrderId={id}
              lines={lines.filter((l) => l.quantity > l.quantityReceived).map((l) => ({ id: l.id, label: l.label, sku: l.sku, remaining: l.quantity - l.quantityReceived }))}
              warehouses={warehouses}
              suppliers={[{ value: supplier.id, label: `${supplier.name} (this order's supplier)` }, ...suppliers.filter((s) => s.value !== supplier.id).map((s) => ({ value: s.value, label: s.label }))]}
              today={localDate()}
              stockMode={inv.shopifyStockMode}
            />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
