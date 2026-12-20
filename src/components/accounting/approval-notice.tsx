import Link from "next/link";
import { Notice } from "@/components/ui";
import { formatDateTime } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import type { approvalsForRecords } from "@/lib/services/approvals";

type Approval = Awaited<ReturnType<typeof approvalsForRecords>>[number];

/** On a record's page: what is waiting for approval on it, and who approved what was posted. */
export function ApprovalNotices({ approvals }: { approvals: Approval[] }) {
  const pending = approvals.filter((a) => a.status === "pending");
  const approved = approvals.filter((a) => a.status === "approved");
  const lastRejected = approvals.find((a) => a.status === "rejected");
  if (!pending.length && !approved.length && !lastRejected) return null;
  return (
    <div className="space-y-3">
      {pending.map((a) => (
        <Notice key={a.id} tone="caution" title={`${a.label} waiting for approval`}>
          <Link href={`/accounting/approvals/${a.id}`} className="font-semibold underline">
            {a.requestNo}
          </Link>{" "}
          for {formatMYR(a.amountMyr)}, raised by {a.requestedByName} on {formatDateTime(a.requestedAt)}. Nothing is posted until someone else approves it.
        </Notice>
      ))}
      {approved.length > 0 && (
        <Notice tone="positive" title="Approved">
          {approved.map((a, i) => (
            <span key={a.id}>
              {i > 0 && " "}
              {a.label}{" "}
              <Link href={`/accounting/approvals/${a.id}`} className="font-semibold underline">
                {a.requestNo}
              </Link>
              : raised by {a.requestedByName}, approved by {a.deciderName} on {a.decidedAt ? formatDateTime(a.decidedAt) : ""}.
            </span>
          ))}
        </Notice>
      )}
      {!pending.length && lastRejected && (
        <Notice tone="neutral" title="A request on this record was rejected">
          <Link href={`/accounting/approvals/${lastRejected.id}`} className="font-semibold underline">
            {lastRejected.requestNo}
          </Link>{" "}
          ({lastRejected.label.toLowerCase()}) was rejected by {lastRejected.deciderName}: {lastRejected.decisionNote}
        </Notice>
      )}
    </div>
  );
}

/** On a list page: requests of these kinds waiting for approval, which are not in the list until approved. */
export function PendingApprovals({ approvals, title = "Waiting for approval" }: { approvals: Approval[]; title?: string }) {
  if (!approvals.length) return null;
  return (
    <Notice tone="caution" title={`${title} (${approvals.length})`}>
      <ul className="mt-1 space-y-1">
        {approvals.map((a) => (
          <li key={a.id}>
            <Link href={`/accounting/approvals/${a.id}`} className="num font-semibold underline">
              {a.requestNo}
            </Link>{" "}
            {a.label.toLowerCase()} · {a.summary} · {formatMYR(a.amountMyr)} · raised by {a.requestedByName}
          </li>
        ))}
      </ul>
    </Notice>
  );
}
