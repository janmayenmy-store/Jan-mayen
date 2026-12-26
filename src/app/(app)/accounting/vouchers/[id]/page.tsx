import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, toSen } from "@/lib/money";
import { ringgitInWords } from "@/lib/money-words";
import { readParams, type SearchParams } from "@/lib/page";
import { VOUCHER_KINDS, approveRefusal, getVoucher, payRefusal, sourceHref } from "@/lib/services/vouchers";
import { VoucherStatusBadge } from "../status-badge";
import { ApproveForm, AttachmentUpload, MarkPaidForm } from "./voucher-client";

export const metadata = { title: "Payment voucher" };

const when = (d: Date | null | undefined) => (d ? new Intl.DateTimeFormat("en-MY", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Kuala_Lumpur" }).format(d) : "");
const ACTIONS: Record<string, string> = {
  "voucher.create": "Prepared",
  "voucher.update": "Changed",
  "voucher.submit": "Submitted for approval",
  "voucher.approve": "Approved",
  "voucher.reject": "Rejected",
  "voucher.cancel": "Cancelled",
  "voucher.pay": "Marked paid and posted",
  "voucher.attach": "Document attached",
  "voucher.detach": "Document removed",
};

function Item({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div>
      <div className="text-[11px] font-semibold uppercase tracking-wide text-mist">{label}</div>
      <div className="mt-0.5 text-[14px]">{children}</div>
    </div>
  );
}

export default async function VoucherPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const { id } = await params;
  const sp = await readParams(searchParams);
  const data = await getVoucher(id);
  if (!data) notFound();
  const { v, lines, attachments, history } = data;
  const amount = Number(v.amount);
  const manage = can(user.role, "accounting.manage");
  const isPreparer = v.preparedBy === user.id;
  const editable = (v.status === "draft" || v.status === "rejected") && (v.kind === "supplier" || v.kind === "expense");
  const approveBlock = v.status === "submitted" ? await approveRefusal(db(), v, user) : null;
  const payBlock = v.status === "approved" ? await payRefusal(db(), v, user) : null;
  const support = attachments.filter((a) => a.purpose === "support");
  const proof = attachments.filter((a) => a.purpose === "proof");
  const correctAt = v.recordedDirectly && v.sourceType !== "supplier_payment" && v.sourceType !== "expense" ? sourceHref(v) : null;

  return (
    <div className="space-y-6">
      <Link href="/accounting/vouchers" className="text-[12.5px] text-mist hover:text-ink">
        ← Payment vouchers
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[22px] font-semibold">{v.voucherNo}</h1>
            <VoucherStatusBadge status={v.status} />
            {data.reconciledAt && <Badge tone="positive">Reconciled {formatDate(data.reconciledAt.slice(0, 10))}</Badge>}
          </div>
          <p className="mt-1 text-[13px] text-graphite">
            {VOUCHER_KINDS[v.kind]} to {v.payee} · {formatMYR(amount)}
          </p>
        </div>
        <div className="flex flex-wrap items-start gap-2">
          <LinkButton href={`/api/vouchers/${v.id}/pdf`} prefetch={false}>
            Download PDF
          </LinkButton>
          {editable && isPreparer && <LinkButton href={`/accounting/vouchers/${v.id}/edit`}>Edit</LinkButton>}
          {editable && isPreparer && (
            <ActionButton url={`/api/vouchers/${v.id}`} body={{ action: "submit" }} variant="primary" confirm="Submit for approval? The voucher is locked while it is reviewed.">
              Submit for approval
            </ActionButton>
          )}
          {manage && ["draft", "submitted", "approved", "rejected"].includes(v.status) && (isPreparer || can(user.role, "accounting.approve")) && (
            <ActionButton url={`/api/vouchers/${v.id}`} body={{ action: "cancel" }} prompt="Why is this voucher cancelled? Nothing has been posted." variant="ghost">
              Cancel voucher
            </ActionButton>
          )}
          {manage && v.status === "paid" && (v.sourceType === "supplier_payment" || v.sourceType === "expense") && (
            <ActionButton url={`/api/vouchers/${v.id}`} body={{ action: "void" }} prompt="Why is this payment void? Its posting is reversed (approval rules for voids apply)." variant="danger">
              Void payment
            </ActionButton>
          )}
        </div>
      </div>

      {sp.from === "expense" && v.status === "draft" && (
        <Notice tone="info" title="This expense needs a payment voucher">
          It is at or above the petty-cash limit, so it is saved as this draft voucher instead of being posted. Attach the bill or receipt and submit it for approval.
        </Notice>
      )}
      {v.status === "draft" && (
        <Notice title="Draft">
          {isPreparer ? "Attach the supporting documents below, check the details, then submit it for approval." : `Prepared by ${data.preparedByName ?? "another user"}; only they can submit it.`}
        </Notice>
      )}
      {v.status === "rejected" && (
        <Notice tone="negative" title={`Rejected by ${data.rejectedByName ?? "the approver"} ${when(v.rejectedAt)}`}>
          {v.rejectionReason} {isPreparer && "Correct it (Edit, or change the documents) and submit it again, or cancel it."}
        </Notice>
      )}
      {v.status === "submitted" && (
        <Card>
          <CardHeader title="Approval" description={`Submitted ${when(v.submittedAt)} by ${data.preparedByName ?? "—"}. Check the supporting documents below before approving. Nothing is posted until it is paid and marked paid.`} />
          <CardBody>{approveBlock ? <p className="text-[13px] text-graphite">{approveBlock}</p> : <ApproveForm voucherId={v.id} />}</CardBody>
        </Card>
      )}
      {v.status === "approved" && (
        <Card>
          <CardHeader
            title="Pay at the bank, then mark it paid"
            description={`${v.approvedBy ? `Approved by ${data.approvedByName ?? "—"} ${when(v.approvedAt)}${v.approvalNote ? ` — “${v.approvalNote}”` : ""}.` : "No second approval was needed under the payment rules."} Transfer ${formatMYR(amount)} to the payee's account shown below, then record the date and the bank's reference here. This posts the payment.`}
          />
          <CardBody>{payBlock ? <p className="text-[13px] text-graphite">{payBlock}</p> : <MarkPaidForm voucherId={v.id} today={localDate()} plannedDate={v.plannedDate} method={v.paymentMethod} />}</CardBody>
        </Card>
      )}
      {v.status === "paid" && (
        <Notice tone="positive" title={`Paid ${formatDate(v.paidDate)}${v.bankReference ? ` · ref ${v.bankReference}` : ""}`}>
          {v.recordedDirectly ? (v.kind === "supplier" || v.kind === "expense" ? "Recorded as paid directly (petty cash, or before payment vouchers were used). " : "Recorded when the payment was made; its approval is in its own module. ") : `Marked paid by ${data.paidByName ?? "—"} ${when(v.paidAt)}. `}
          {data.entryNo && v.journalEntryId && (
            <>
              Posted as{" "}
              <Link href={`/accounting/journal/${v.journalEntryId}`} className="font-semibold hover:underline">
                {data.entryNo}
              </Link>
              .{" "}
            </>
          )}
          {!data.reconciledAt && "Not yet matched to the bank statement (Accounting → Reconciliation)."}
          {correctAt && (
            <>
              {" "}
              To correct it, go to{" "}
              <Link href={correctAt} className="font-semibold hover:underline">
                where it was recorded
              </Link>
              .
            </>
          )}
        </Notice>
      )}
      {v.status === "void" && (
        <Notice tone="negative" title={`Void ${when(v.voidedAt)}`}>
          {v.voidReason} The payment's posting was reversed.
        </Notice>
      )}
      {v.status === "cancelled" && (
        <Notice title={`Cancelled ${when(v.cancelledAt)}`}>
          {v.cancelReason} Nothing was posted.
        </Notice>
      )}

      <Card>
        <CardHeader title="Payment" />
        <CardBody>
          <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-3">
            <Item label="Pay to">{v.payee}</Item>
            <Item label="Amount">
              <span className="num font-semibold">{formatMYR(amount)}</span>
              <span className="block text-[12px] text-graphite">{ringgitInWords(toSen(v.amount))}</span>
            </Item>
            <Item label="Type">{VOUCHER_KINDS[v.kind]}</Item>
            <Item label="Payee's bank">
              {[v.payeeBankName, v.payeeAccountName].filter(Boolean).join(" · ") || (v.kind === "salary" ? "Each employee's account (Payroll → bank list)" : <span className="text-mist">Not recorded</span>)}
              {v.payeeAccountNo && <span className="num block">{v.payeeAccountNo}</span>}
              {!v.payeeAccountNo && v.kind === "supplier" && v.supplierId && (
                <Link href={`/suppliers/${v.supplierId}`} className="block text-[12px] text-mist hover:text-ink">
                  Add the supplier&apos;s bank details →
                </Link>
              )}
            </Item>
            <Item label="Pay from">{v.paymentMethod === "cash" ? "Cash" : data.bankName ? `${data.bankName}${data.bankMasked ? ` (${data.bankMasked})` : ""}` : "—"}</Item>
            <Item label={v.paidDate ? "Paid on" : "Planned payment date"}>{formatDate(v.paidDate ?? v.plannedDate) || "—"}</Item>
            <Item label="Prepared by">
              {data.preparedByName ?? "—"}
              <span className="block text-[12px] text-mist">{when(v.createdAt)}</span>
            </Item>
            <Item label="Approved by">
              {v.approvedBy ? data.approvedByName : v.status === "approved" || v.status === "paid" ? (v.recordedDirectly ? "Recorded directly" : "Not needed under the rules") : "—"}
              {v.approvedAt && <span className="block text-[12px] text-mist">{when(v.approvedAt)}</span>}
            </Item>
            <Item label="Bank reference">{v.bankReference || "—"}</Item>
          </div>
          <p className="mt-5 text-[13px] text-graphite">{v.description}</p>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Paid for" description={`Debits below; the credit is ${v.paymentMethod === "cash" ? "1000 Cash" : data.bankLedger ? `${data.bankLedger} ${data.bankName ?? "bank"}` : "the bank account paid from"}.`} />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th>Item</th>
                <th>Account</th>
                <th className="r">Amount</th>
              </tr>
            </thead>
            <tbody>
              {lines.map((l, i) => (
                <tr key={i}>
                  <td>
                    {l.href ? (
                      <Link href={l.href} className="font-medium hover:underline">
                        {l.label}
                      </Link>
                    ) : (
                      l.label
                    )}
                    {l.reference && <span className="block text-[12px] text-mist">{l.reference}</span>}
                  </td>
                  <td className="text-[13px] text-graphite">{l.account}</td>
                  <td className="r num">{formatMYR(l.amount)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="font-semibold">
                <td colSpan={2}>Total</td>
                <td className="r num">{formatMYR(amount)}</td>
              </tr>
            </tfoot>
          </Table>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Documents" description="Kept in the ERP with the voucher and included in the nightly backup. Once submitted, supporting documents can no longer be removed." />
        <CardBody className="space-y-4">
          {attachments.length === 0 ? (
            <p className="text-[13px] text-mist">No documents attached.</p>
          ) : (
            <ul className="divide-y divide-line">
              {[...support, ...proof].map((a) => {
                const removable = manage && (a.purpose === "support" ? v.status === "draft" || v.status === "rejected" : v.status === "approved") && (a.uploadedBy === user.id || isPreparer);
                return (
                  <li key={a.id} className="flex flex-wrap items-center justify-between gap-2 py-2">
                    <span>
                      <a href={`/api/vouchers/attachments/${a.id}`} target="_blank" rel="noopener" className="font-medium hover:underline">
                        {a.filename}
                      </a>
                      <span className="ml-2 text-[12px] text-mist">
                        {a.purpose === "proof" ? "Bank confirmation" : "Supporting"} · {Math.max(1, Math.round(a.sizeBytes / 1024))} KB · {a.uploadedByName ?? "—"}, {when(a.createdAt)}
                      </span>
                    </span>
                    {removable && (
                      <ActionButton url={`/api/vouchers/attachments/${a.id}`} method="DELETE" size="sm" variant="ghost" confirm={`Remove ${a.filename}?`}>
                        Remove
                      </ActionButton>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
          {manage && (v.status === "draft" || v.status === "rejected") && <AttachmentUpload voucherId={v.id} purpose="support" label="Attach supporting documents" />}
          {manage && (v.status === "approved" || v.status === "paid") && <AttachmentUpload voucherId={v.id} purpose="proof" label="Attach bank confirmation" />}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="History" description="Who did what, and when. The approval record replaces signatures." />
        <CardBody className="p-0">
          <Table>
            <tbody>
              {v.recordedDirectly && (
                <tr>
                  <td className="whitespace-nowrap text-[13px] text-graphite">{when(v.paidAt ?? v.createdAt)}</td>
                  <td className="font-medium">Recorded as paid</td>
                  <td className="text-[13px]">{data.preparedByName ?? "—"}</td>
                  <td className="text-[13px] text-graphite">{v.approvedBy ? `Approved by ${data.approvedByName ?? "—"} ${when(v.approvedAt)} in its own module` : ""}</td>
                </tr>
              )}
              {history.map((h, i) => (
                <tr key={i}>
                  <td className="whitespace-nowrap text-[13px] text-graphite">{when(h.at)}</td>
                  <td className="font-medium">{ACTIONS[h.action] ?? h.action}</td>
                  <td className="text-[13px]">{h.who ?? "—"}</td>
                  <td className="text-[13px] text-graphite">{h.summary}</td>
                </tr>
              ))}
              {v.status === "void" && (
                <tr>
                  <td className="whitespace-nowrap text-[13px] text-graphite">{when(v.voidedAt)}</td>
                  <td className="font-medium">Void</td>
                  <td />
                  <td className="text-[13px] text-graphite">{v.voidReason}</td>
                </tr>
              )}
              {data.reconciledAt && (
                <tr>
                  <td className="whitespace-nowrap text-[13px] text-graphite">{formatDate(data.reconciledAt.slice(0, 10))}</td>
                  <td className="font-medium">Matched to the bank statement</td>
                  <td />
                  <td />
                </tr>
              )}
            </tbody>
          </Table>
        </CardBody>
      </Card>
    </div>
  );
}
