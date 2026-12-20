import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMoney, formatMYR, formatNumber } from "@/lib/money";
import { label } from "@/lib/status";
import { invoiceDetail } from "@/lib/services/purchasing-queries";
import { approvalsForRecords } from "@/lib/services/approvals";
import { ApprovalNotices } from "@/components/accounting/approval-notice";
import { creditsOnInvoice } from "@/lib/services/supplier-credits-queries";
import { invoiceTone } from "../../tones";

export const metadata = { title: "Supplier invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [d, credits, approvals] = await Promise.all([invoiceDetail(id), creditsOnInvoice(id), approvalsForRecords([id])]);
  if (!d) notFound();
  const { inv, supplier, lines } = d;
  const manage = can(user.role, "accounting.manage");
  const open = ["posted", "partially_paid"].includes(inv.status);
  const outstanding = Number(inv.totalMyr) - Number(inv.amountPaidMyr);
  const overdue = open && inv.dueDate < localDate();
  const url = `/api/purchasing/invoices/${id}`;
  const waiting = approvals.some((a) => a.status === "pending");

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/purchasing/invoices" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Supplier invoices
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            {inv.supplierInvoiceNo} <span className="num text-[14px] font-semibold text-mist">{inv.internalNo}</span>
            <Badge tone={invoiceTone(inv.status, inv.dueDate)}>{overdue ? "Overdue" : label(inv.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            <Link href={`/suppliers/${supplier.id}`} className="font-semibold hover:underline">
              {supplier.name}
            </Link>{" "}
            · dated {formatDate(inv.invoiceDate)} · due {formatDate(inv.dueDate)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && inv.status === "draft" && !waiting && (
            <ActionButton url={url} body={{ action: "post" }} variant="primary" confirm={`Post ${inv.internalNo}? ${formatMYR(inv.totalMyr)} will be recorded as owed to ${supplier.name}.`}>
              Post invoice
            </ActionButton>
          )}
          {manage && open && (
            <LinkButton href={`/purchasing/payments/new?supplier=${supplier.id}&invoice=${id}`} variant="primary">
              Record payment
            </LinkButton>
          )}
          {manage && inv.status !== "draft" && inv.status !== "void" && (
            <LinkButton href={`/purchasing/credit-notes/new?invoice=${id}`}>Record credit note</LinkButton>
          )}
          {manage && inv.status !== "void" && Number(inv.amountPaidMyr) === 0 && !(waiting && inv.status !== "draft") && (
            <ActionButton url={url} body={{ action: "void" }} prompt={inv.status === "draft" ? "Reason for voiding this draft" : "Reason for voiding (the ledger entry will be reversed)"} variant="danger">
              Void
            </ActionButton>
          )}
        </div>
      </div>

      {inv.status === "draft" && !waiting && <Notice tone="info">Draft: not yet in accounts payable or the ledger. Check the lines against the supplier&apos;s document, then post.</Notice>}
      <ApprovalNotices approvals={approvals} />

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <Card className="lg:col-span-2">
          <CardHeader title="Lines" />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Description</th>
                  <th>Account</th>
                  <th className="r">Qty</th>
                  <th className="r">Unit price</th>
                  <th className="r">Amount</th>
                </tr>
              </thead>
              <tbody>
                {lines.map((l) => (
                  <tr key={l.id}>
                    <td>
                      {l.description}
                      {l.taxCode && <div className="text-[11.5px] text-mist">Tax code {l.taxCode}</div>}
                    </td>
                    <td className="text-[12.5px]">
                      <span className="num">{l.accountCode}</span> {l.accountName}
                    </td>
                    <td className="r num">{formatNumber(Number(l.quantity))}</td>
                    <td className="r num">{formatMoney(l.unitPrice, inv.currency)}</td>
                    <td className="r num">{formatMoney(l.amount, inv.currency)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
            <dl className="ml-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 px-5 py-4 text-[13px]">
              <dt className="text-graphite">Subtotal</dt>
              <dd className="num text-right">{formatMoney(inv.subtotal, inv.currency)}</dd>
              <dt className="text-graphite">Tax</dt>
              <dd className="num text-right">{formatMoney(inv.taxAmount, inv.currency)}</dd>
              <dt className="font-semibold text-ink">Total</dt>
              <dd className="num text-right font-semibold">{formatMoney(inv.total, inv.currency)}</dd>
              {inv.currency !== "MYR" && (
                <>
                  <dt className="text-graphite">In MYR at {Number(inv.exchangeRate)}</dt>
                  <dd className="num text-right">{formatMYR(inv.totalMyr)}</dd>
                </>
              )}
              {inv.status !== "draft" && inv.status !== "void" && (
                <>
                  <dt className="text-graphite">Paid or credited</dt>
                  <dd className="num text-right">{formatMYR(inv.amountPaidMyr)}</dd>
                  <dt className="font-semibold text-ink">Outstanding</dt>
                  <dd className={overdue ? "num text-right font-semibold text-negative" : "num text-right font-semibold"}>{formatMYR(outstanding)}</dd>
                </>
              )}
            </dl>
          </CardBody>
        </Card>
        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Purchase order", value: d.po ? <Link href={`/purchasing/orders/${d.po.id}`} className="num hover:underline">{d.po.no}</Link> : null },
                  { label: "Goods receipt", value: d.grn ? <Link href={`/purchasing/receipts/${d.grn.id}`} className="num hover:underline">{d.grn.no}</Link> : null },
                  { label: "Payment terms", value: `${supplier.paymentTermsDays} days` },
                  { label: "Note", value: inv.note ? <span className="whitespace-pre-line">{inv.note}</span> : null },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Payments and credits" />
            <CardBody className={d.payments.length || credits.length ? "p-0" : undefined}>
              {d.payments.length === 0 && credits.length === 0 ? (
                <p className="text-[12.5px] text-mist">No payments allocated.</p>
              ) : (
                <Table>
                  <tbody>
                    {d.payments.map((p) => (
                      <tr key={p.id}>
                        <td>
                          <span className="num font-semibold">{p.paymentNo}</span>
                          <div className="text-[11.5px] text-mist">
                            {formatDate(p.date)}
                            {p.reference ? ` · ${p.reference}` : ""}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(p.amount)}</td>
                      </tr>
                    ))}
                    {credits.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <Link href={`/purchasing/credit-notes/${c.credit_note_id}`} className="font-semibold hover:underline">
                            Credit {c.supplier_credit_note_no}
                          </Link>
                          <div className="num text-[11.5px] text-mist">
                            {c.credit_no} · {formatDate(c.applied_date)}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(c.amount_myr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </div>
  );
}
