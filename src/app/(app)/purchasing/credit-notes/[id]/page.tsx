import Link from "next/link";
import { notFound } from "next/navigation";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMoney, formatMYR, formatNumber } from "@/lib/money";
import { label } from "@/lib/status";
import { bankAccountOptions } from "@/lib/services/accounting-queries";
import { openInvoices } from "@/lib/services/purchasing-queries";
import { supplierCreditDetail } from "@/lib/services/supplier-credits-queries";
import { creditTone } from "../../tones";
import { CreditApplyForm } from "./apply-form";

export const metadata = { title: "Supplier credit note" };

const EVENT = (e: string) => (e === "main" ? "Credit note posted" : e === "main:reversal" ? "Reversal (void)" : e.startsWith("refund:") ? (e.endsWith(":reversal") ? "Refund reversed" : "Refund received") : e);

export default async function CreditNotePage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("purchasing.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const d = await supplierCreditDetail(id);
  if (!d) notFound();
  const { cn, lines, applications, entries } = d;
  const manage = can(user.role, "accounting.manage");
  const open = cn.status === "posted" || cn.status === "partially_applied";
  const free = Number(cn.total_myr) - Number(cn.amount_applied_myr);
  const url = `/api/purchasing/credit-notes/${id}`;
  const [invoices, banks] = manage && open ? await Promise.all([openInvoices(cn.supplier_id), bankAccountOptions()]) : [[], []];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/purchasing/credit-notes" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Supplier credit notes
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            {cn.supplier_credit_note_no} <span className="num text-[14px] font-semibold text-mist">{cn.credit_no}</span>
            <Badge tone={creditTone(cn.status)}>{label(cn.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-graphite">
            <Link href={`/suppliers/${cn.supplier_id}`} className="font-semibold hover:underline">
              {cn.supplier}
            </Link>{" "}
            · dated {formatDate(cn.credit_date)}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {manage && cn.status === "draft" && (
            <ActionButton
              url={url}
              body={{ action: "post" }}
              variant="primary"
              confirm={`Post ${cn.credit_no}? ${formatMYR(cn.total_myr)} comes off what you owe ${cn.supplier}${cn.invoice_no ? `, used on ${cn.invoice_no} as far as it is still open` : ""}.`}
            >
              Post credit note
            </ActionButton>
          )}
          {manage && cn.status !== "void" && Number(cn.amount_applied_myr) === 0 && (
            <ActionButton url={url} body={{ action: "void" }} prompt={cn.status === "draft" ? "Reason for voiding this draft" : "Reason for voiding (the ledger entry will be reversed)"} variant="danger">
              Void
            </ActionButton>
          )}
        </div>
      </div>

      {cn.status === "draft" && <Notice tone="info">Draft: payables and the ledger are unchanged. Check the lines against the supplier&apos;s document, then post.</Notice>}
      {open && (
        <Notice tone="caution" title={`${formatMYR(free)} unused`}>
          The supplier owes you this until it is used on one of their invoices or they refund it. It already reduces accounts payable.
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-3 lg:items-start">
        <div className="space-y-5 lg:col-span-2">
          <Card>
            <CardHeader title="Lines" />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Description</th>
                    <th>Account credited</th>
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
                        {l.tax_code && <div className="text-[11.5px] text-mist">Tax code {l.tax_code}</div>}
                      </td>
                      <td className="text-[12.5px]">
                        <span className="num">{l.code}</span> {l.account}
                      </td>
                      <td className="r num">{formatNumber(Number(l.quantity))}</td>
                      <td className="r num">{formatMoney(l.unit_price, cn.currency)}</td>
                      <td className="r num">{formatMoney(l.amount, cn.currency)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
              <dl className="ml-auto grid max-w-xs grid-cols-[1fr_auto] gap-x-6 gap-y-1.5 px-5 py-4 text-[13px]">
                <dt className="text-graphite">Subtotal</dt>
                <dd className="num text-right">{formatMoney(cn.subtotal, cn.currency)}</dd>
                <dt className="text-graphite">Tax</dt>
                <dd className="num text-right">{formatMoney(cn.tax_amount, cn.currency)}</dd>
                <dt className="font-semibold text-ink">Total</dt>
                <dd className="num text-right font-semibold">{formatMoney(cn.total, cn.currency)}</dd>
                {cn.currency !== "MYR" && (
                  <>
                    <dt className="text-graphite">In MYR at {Number(cn.exchange_rate)}</dt>
                    <dd className="num text-right">{formatMYR(cn.total_myr)}</dd>
                  </>
                )}
                {cn.status !== "draft" && cn.status !== "void" && (
                  <>
                    <dt className="text-graphite">Used or refunded</dt>
                    <dd className="num text-right">{formatMYR(cn.amount_applied_myr)}</dd>
                    <dt className="font-semibold text-ink">Unused</dt>
                    <dd className="num text-right font-semibold">{formatMYR(free)}</dd>
                  </>
                )}
              </dl>
            </CardBody>
          </Card>

          {manage && open && (
            <>
              <Card>
                <CardHeader title="Use on invoices" description={`Spread the ${formatMYR(free)} left over ${cn.supplier}'s open invoices. Each invoice counts it as paid; no new ledger entry is needed.`} />
                <CardBody>
                  <CreditApplyForm
                    creditNoteId={id}
                    free={free}
                    today={localDate()}
                    invoices={invoices.map((i) => ({ id: i.id, supplierInvoiceNo: i.supplier_invoice_no, internalNo: i.internal_no, dueDate: i.due_date, outstanding: Number(i.outstanding) }))}
                  />
                </CardBody>
              </Card>
              <Card>
                <CardHeader title="Refund received" description="The supplier paid the credit back. Posts Dr the bank account, Cr 2000 Accounts payable." />
                <CardBody>
                  <EntityForm
                    url={url}
                    submitLabel="Record refund"
                    extra={{ action: "refund" }}
                    initial={{ date: localDate(), amount: free.toFixed(2), bankAccountId: banks.length === 1 ? banks[0].value : "" }}
                    fields={[
                      { name: "date", label: "Date received", type: "date", required: true },
                      { name: "bankAccountId", label: "Into bank account", type: "select", required: true, options: banks },
                      { name: "amount", label: "Amount (RM)", type: "money", required: true, max: free },
                      { name: "reference", label: "Reference", placeholder: "Bank reference or the supplier's payment advice" },
                    ]}
                  />
                </CardBody>
              </Card>
            </>
          )}
        </div>

        <div className="space-y-5">
          <Card>
            <CardHeader title="Details" />
            <CardBody>
              <DefinitionList
                items={[
                  {
                    label: "Invoice credited",
                    value: cn.invoice_id ? (
                      <Link href={`/purchasing/invoices/${cn.invoice_id}`} className="hover:underline">
                        {cn.invoice_no} <span className="num text-mist">{cn.invoice_internal_no}</span>
                      </Link>
                    ) : null,
                  },
                  {
                    label: "Goods returned",
                    value: cn.return_id ? (
                      <Link href={`/purchasing/returns/${cn.return_id}`} className="num hover:underline">
                        {cn.return_no}
                      </Link>
                    ) : null,
                  },
                  { label: "Recorded by", value: cn.created_by },
                  { label: "Note", value: cn.note ? <span className="whitespace-pre-line">{cn.note}</span> : null },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Used" />
            <CardBody className={applications.length ? "p-0" : undefined}>
              {applications.length === 0 ? (
                <p className="text-[12.5px] text-mist">Not used yet.</p>
              ) : (
                <Table>
                  <tbody>
                    {applications.map((a) => (
                      <tr key={a.id}>
                        <td>
                          {a.kind === "invoice" ? (
                            <Link href={`/purchasing/invoices/${a.invoice_id}`} className="font-semibold hover:underline">
                              {a.invoice_no}
                            </Link>
                          ) : (
                            <span className="font-semibold">Refund to {a.bank}</span>
                          )}
                          <div className="text-[11.5px] text-mist">
                            {formatDate(a.applied_date)}
                            {a.reference ? ` · ${a.reference}` : ""}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(a.amount_myr)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Ledger entries" />
            <CardBody className={entries.length ? "p-0" : undefined}>
              {entries.length === 0 ? (
                <p className="text-[12.5px] text-mist">None yet.</p>
              ) : (
                <Table>
                  <tbody>
                    {entries.map((e) => (
                      <tr key={e.id}>
                        <td>
                          <Link href={`/accounting/journal/${e.id}`} className="num font-semibold hover:underline">
                            {e.entry_no}
                          </Link>
                          <div className="text-[11.5px] text-mist">
                            {formatDate(e.entry_date)} · {EVENT(e.source_event)}
                          </div>
                        </td>
                        <td className="r num">{formatMYR(e.amount)}</td>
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
