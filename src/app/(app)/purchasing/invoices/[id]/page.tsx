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
import { InvoiceWithholdingForm } from "@/components/accounting/withholding-forms";
import { invoiceWithholdings, listWithholdingCodes } from "@/lib/services/withholding-tax";
import { invoiceTone } from "../../tones";

export const metadata = { title: "Supplier invoice" };

export default async function InvoicePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [d, credits, approvals, withholdings, whtCodes] = await Promise.all([invoiceDetail(id), creditsOnInvoice(id), approvalsForRecords([id]), invoiceWithholdings(id), listWithholdingCodes({ activeOnly: true })]);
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
          {manage && inv.status !== "void" && Number(inv.amountPaidMyr) - Number(inv.withheldMyr) === 0 && !withholdings.some((w) => w.remittanceNo) && !(waiting && inv.status !== "draft") && (
            <ActionButton url={url} body={{ action: "void" }} prompt={inv.status === "draft" ? "Reason for voiding this draft" : "Reason for voiding (the ledger entry will be reversed)"} variant="danger">
              Void
            </ActionButton>
          )}
        </div>
      </div>

      {inv.status === "draft" && !waiting && <Notice tone="info">Draft: not yet in accounts payable or the ledger. Check the lines against the supplier&apos;s document, then post.</Notice>}
      <ApprovalNotices approvals={approvals} />

      {inv.status === "draft" && !withholdings.length && (supplier.withholdingCodeId || (supplier.country && supplier.country !== "MY")) && (
        <Notice tone="caution" title="Withholding tax?">
          {supplier.name} is {supplier.withholdingCodeId ? "set to have withholding tax on its invoices" : "outside Malaysia"}. Payments to non-residents for services, royalties, interest and contracts may need tax withheld; enter it below before posting, or leave it blank if none applies.
        </Notice>
      )}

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
                  {Number(inv.withheldMyr) > 0 && (
                    <>
                      <dt className="text-graphite">Withholding tax (to LHDN)</dt>
                      <dd className="num text-right">{formatMYR(inv.withheldMyr)}</dd>
                    </>
                  )}
                  <dt className="text-graphite">Paid or credited</dt>
                  <dd className="num text-right">{formatMYR(Number(inv.amountPaidMyr) - Number(inv.withheldMyr))}</dd>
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
          {(withholdings.length > 0 || (manage && inv.status === "draft")) && (
            <Card>
              <CardHeader
                title="Withholding tax"
                description={inv.status === "draft" ? "Deducted when the invoice is posted and owed to LHDN within one month." : `${formatMYR(inv.withheldMyr)} withheld for LHDN; the supplier is owed the rest.`}
              />
              <CardBody className={inv.status === "draft" && manage ? undefined : "p-0"}>
                {inv.status === "draft" && manage ? (
                  <InvoiceWithholdingForm
                    invoiceId={id}
                    totalMyr={Number(inv.totalMyr)}
                    suggestedCodeId={whtCodes.some(({ c }) => c.id === supplier.withholdingCodeId) ? supplier.withholdingCodeId : null}
                    codes={whtCodes.map(({ c }) => ({ id: c.id, code: c.code, label: c.label, ratePct: Number(c.ratePct), base: c.base, form: c.form }))}
                    initial={withholdings.map(({ w }) => ({ codeId: w.codeId, baseMyr: Number(w.baseMyr), ratePct: Number(w.ratePct), rateNote: w.rateNote }))}
                  />
                ) : (
                  <Table>
                    <tbody>
                      {withholdings.map(({ w, remittanceNo, remittanceDate }) => (
                        <tr key={w.id}>
                          <td>
                            <span className="font-semibold">{w.code}</span> <span className="text-mist">{w.form}</span>
                            <div className="text-[11.5px] text-mist">
                              {Number(w.ratePct)}% of {formatMYR(w.baseMyr)}
                              {w.rateNote ? ` · ${w.rateNote}` : ""}
                            </div>
                            <div className="text-[11.5px] text-mist">
                              {remittanceNo ? `Paid to LHDN ${formatDate(remittanceDate)} (${remittanceNo})` : w.dueOn ? `Due to LHDN ${formatDate(w.dueOn)}` : "Withheld on posting"}
                            </div>
                          </td>
                          <td className="r num">{formatMYR(w.amountMyr)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </Table>
                )}
              </CardBody>
            </Card>
          )}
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
