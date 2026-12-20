import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table, type Tone } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime } from "@/lib/dates";
import { formatMYR, toSen } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { approvalLimitSen, eligibleApprovers, getApproval } from "@/lib/services/approvals";
import { approvalView, resultHref } from "@/lib/services/approval-queries";
import { db } from "@/lib/db";

export const metadata = { title: "Approval request" };

const TONE: Record<string, Tone> = { pending: "caution", approved: "positive", rejected: "negative", cancelled: "neutral" };
const LABEL: Record<string, string> = { pending: "Waiting for approval", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

export default async function ApprovalPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("accounting.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const r = await getApproval(id);
  if (!r) notFound();
  const [view, settings] = await Promise.all([approvalView(r.documentType, r.payload, r.documentId), getSettings("approvals")]);
  const amountSen = toSen(r.amountMyr);
  const pending = r.status === "pending";
  const mine = r.requestedBy === user.id;
  const prepared = r.preparedBy === user.id;
  const limit = approvalLimitSen(user.role, settings);
  const approver = can(user.role, "accounting.approve");
  const approvers = pending ? await eligibleApprovers(db(), amountSen, [r.requestedBy, r.preparedBy]) : [];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <Link href="/accounting/approvals" className="text-[12.5px] text-mist hover:text-ink">
            ← Approvals
          </Link>
          <h2 className="mt-1 flex flex-wrap items-center gap-2 text-[22px] font-bold tracking-tight">
            <span className="num">{r.requestNo}</span>
            <Badge tone={TONE[r.status]}>{LABEL[r.status]}</Badge>
          </h2>
          <p className="mt-1 text-[13.5px] text-graphite">
            {r.label}: {r.summary}
          </p>
        </div>
        {pending && (
          <div className="flex flex-wrap items-start gap-2">
            {mine && (
              <ActionButton url={`/api/approvals/${r.id}`} body={{ action: "cancel" }} confirm={`Cancel ${r.requestNo}? Nothing will be posted.`}>
                Cancel request
              </ActionButton>
            )}
            {approver && !mine && !prepared && (
              <>
                <ActionButton url={`/api/approvals/${r.id}`} body={{ action: "reject" }} prompt="Why is it rejected? The requester sees this reason." variant="danger">
                  Reject
                </ActionButton>
                {amountSen <= limit && (
                  <ActionButton url={`/api/approvals/${r.id}`} body={{ action: "approve" }} confirm={`Approve ${r.requestNo} and post it now (${formatMYR(r.amountMyr)})?`} variant="primary">
                    Approve and post
                  </ActionButton>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {pending && (mine || prepared) && (
        <Notice tone="info" title={mine ? "You raised this request" : "You prepared this document"}>
          Someone else must approve it. {approvers.length ? `It can be approved by ${approvers.map((a) => a.name).join(", ")}.` : "No other active user can approve this amount: add a Finance Manager or Director under Settings → Users, or ask the Super Administrator to review the approval rules."}
        </Notice>
      )}
      {pending && approver && !mine && !prepared && amountSen > limit && (
        <Notice tone="caution" title="Above your approval limit">
          {formatMYR(r.amountMyr)} is more than the {formatMYR(limit / 100)} a Finance Manager may approve. A Director or the Super Administrator must approve it; you can still reject it.
        </Notice>
      )}
      {r.status === "approved" && r.resultId && (
        <Notice tone="positive" title={`Approved by ${r.deciderName} and posted`}>
          Posted as{" "}
          {resultHref(r.resultType, r.resultId, r.resultRef, r.payload) ? (
            <Link href={resultHref(r.resultType, r.resultId, r.resultRef, r.payload)!} className="font-semibold underline">
              {r.resultRef}
            </Link>
          ) : (
            r.resultRef
          )}
          . {r.decisionNote ? `Note: ${r.decisionNote}` : ""}
        </Notice>
      )}
      {r.status === "rejected" && (
        <Notice tone="negative" title={`Rejected by ${r.deciderName}`}>
          {r.decisionNote}. Nothing was posted; correct it and enter it again if it is still needed.
        </Notice>
      )}
      {r.status === "cancelled" && (
        <Notice tone="neutral" title="Cancelled">
          {r.decisionNote}. Nothing was posted.
        </Notice>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="What will be posted" description={pending ? "Approving runs this posting exactly as entered. It is checked again at approval, so a closed period or a changed document stops it." : undefined} />
          <CardBody className={view.lines ? "space-y-4" : undefined}>
            {view.record && (
              <p className="text-[13.5px]">
                <Link href={view.record.href} className="font-semibold underline">
                  {view.record.label}
                </Link>
              </p>
            )}
            {view.fields.length > 0 && <DefinitionList items={view.fields.map((f) => ({ label: f.label, value: f.href ? <Link href={f.href} className="hover:underline">{f.value}</Link> : f.value || "—" }))} />}
          </CardBody>
          {view.lines && (
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    {view.lines.columns.map((c) => (
                      <th key={c.key} className={c.money ? "r" : undefined}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {view.lines.rows.map((row, i) => (
                    <tr key={i}>
                      {view.lines!.columns.map((c) => (
                        <td key={c.key} className={c.money ? "r num" : undefined}>
                          {c.money ? (row[c.key] === null ? "" : formatMYR(row[c.key])) : row[c.key]}
                        </td>
                      ))}
                    </tr>
                  ))}
                </tbody>
              </Table>
            </CardBody>
          )}
        </Card>

        <Card>
          <CardHeader title="Request" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Amount", value: <span className="num font-semibold">{formatMYR(r.amountMyr)}</span> },
                { label: "Raised by", value: r.requestedByName },
                { label: "Raised at", value: formatDateTime(r.requestedAt) },
                ...(r.decidedAt ? [{ label: r.status === "cancelled" ? "Cancelled at" : "Decided at", value: formatDateTime(r.decidedAt) }] : []),
                ...(r.deciderName && r.status !== "cancelled" ? [{ label: r.status === "approved" ? "Approved by" : "Rejected by", value: r.deciderName }] : []),
                ...(r.status === "approved" && r.decisionNote ? [{ label: "Approver's note", value: r.decisionNote }] : []),
              ]}
            />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
