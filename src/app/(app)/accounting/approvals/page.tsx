import Link from "next/link";
import { Badge, Card, CardBody, EmptyState, Notice, Table, Tabs, type Tone } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime } from "@/lib/dates";
import { formatMYR, toSen } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { approvalLimitSen, listApprovals } from "@/lib/services/approvals";
import { vouchersAwaiting } from "@/lib/services/vouchers";

export const metadata = { title: "Approvals" };

const STATUS_TONE: Record<string, Tone> = { pending: "caution", approved: "positive", rejected: "negative", cancelled: "neutral" };
const STATUS_LABEL: Record<string, string> = { pending: "Waiting", approved: "Approved", rejected: "Rejected", cancelled: "Cancelled" };

export default async function ApprovalsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const approver = can(user.role, "accounting.approve");
  const views = [
    ...(approver ? [{ id: "waiting", label: "Waiting for me", href: "/accounting/approvals?view=waiting" }] : []),
    ...(can(user.role, "accounting.manage") ? [{ id: "mine", label: "My requests", href: "/accounting/approvals?view=mine" }] : []),
    { id: "pending", label: "All waiting", href: "/accounting/approvals?view=pending" },
    { id: "all", label: "History", href: "/accounting/approvals?view=all" },
  ];
  const view = views.some((v) => v.id === params.view) ? String(params.view) : views[0].id;
  const [rows, settings, vouchers] = await Promise.all([
    listApprovals(view === "waiting" ? { waitingFor: user.id } : view === "mine" ? { requestedBy: user.id } : view === "pending" ? { status: "pending" } : {}),
    getSettings("approvals"),
    approver ? vouchersAwaiting(user.id) : Promise.resolve([]),
  ]);
  const limit = approvalLimitSen(user.role, settings);

  return (
    <div className="space-y-5">
      <Notice title="Postings that need a second person">
        Manual journals{settings.journalThreshold > 0 ? " above their threshold" : ""}, expenses from {formatMYR(settings.expenseThreshold)} and supplier invoices from {formatMYR(settings.supplierInvoiceThreshold)} wait here until someone other than the person who raised or prepared them approves.
        Nothing reaches the ledger before then.{" "}
        {approver ? (Number.isFinite(limit) ? `You can approve up to ${formatMYR(limit / 100)}.` : "You can approve any amount.") : "Finance Managers, Directors and the Super Administrator approve."}{" "}
        {can(user.role, "settings.view") && (
          <Link href="/settings/rules#approvals" className="underline">
            Approval rules
          </Link>
        )}
      </Notice>
      {vouchers.length > 0 && (
        <Notice tone="caution" title={`${vouchers.length} payment voucher(s) waiting for approval`}>
          Supplier and expense payments are approved on their payment voucher, with the supporting documents.{" "}
          <Link href="/accounting/vouchers?status=submitted" className="font-semibold underline">
            Open the payment vouchers
          </Link>
        </Notice>
      )}
      <Tabs tabs={views} active={view} />
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title={view === "waiting" ? "Nothing is waiting for you" : "No approval requests"} description={view === "waiting" ? "Requests raised by others appear here. Your own requests are approved by someone else." : "Requests appear when a posting reaches its approval threshold."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Request</th>
                  <th>What</th>
                  <th>Raised by</th>
                  <th className="r">Amount</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td className="min-w-[140px]">
                      <Link href={`/accounting/approvals/${r.id}`} className="num font-semibold hover:underline">
                        {r.requestNo}
                      </Link>
                      <div className="whitespace-nowrap text-[11.5px] text-mist">{formatDateTime(r.requestedAt)}</div>
                    </td>
                    <td className="max-w-[420px]">
                      <div className="text-[12px] font-semibold text-graphite">{r.label}</div>
                      <span className="line-clamp-2">{r.summary}</span>
                    </td>
                    <td>{r.requestedByName}</td>
                    <td className="r num">{formatMYR(Number(r.amountMyr))}</td>
                    <td>
                      <Badge tone={STATUS_TONE[r.status]}>{STATUS_LABEL[r.status]}</Badge>
                      {r.deciderName && r.status !== "cancelled" && <div className="mt-1 text-[11.5px] text-mist">by {r.deciderName}</div>}
                      {r.status === "pending" && view === "waiting" && toSen(r.amountMyr) > limit && <div className="mt-1 text-[11.5px] text-mist">Above your limit</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
