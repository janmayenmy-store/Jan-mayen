import Link from "next/link";
import { notFound } from "next/navigation";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { journalDetail, SOURCE_LABEL, sourceHref } from "@/lib/services/accounting-queries";
import { approvalsForRecords } from "@/lib/services/approvals";
import { ApprovalNotices } from "@/components/accounting/approval-notice";

export const metadata = { title: "Journal entry" };

export default async function JournalEntryPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("accounting.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [e, approvals] = await Promise.all([journalDetail(id), approvalsForRecords([id])]);
  if (!e) notFound();
  const reversalWaiting = approvals.some((a) => a.status === "pending" && a.documentType === "journal_reversal");
  const href = sourceHref(e.sourceType, e.sourceId, e.orderId);
  const debit = e.lines.reduce((a, l) => a + l.debit, 0);
  const credit = e.lines.reduce((a, l) => a + l.credit, 0);
  const canReverse = e.sourceType === "manual" && !e.reversedBy && !e.reversalOf && e.status === "posted" && !reversalWaiting && can(user.role, "accounting.manage");
  const sourceLabel = SOURCE_LABEL[e.sourceType] ?? e.sourceType;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <Link href="/accounting/journal" className="text-[12.5px] text-mist hover:text-ink">
            ← Journal
          </Link>
          <h2 className="mt-1 flex flex-wrap items-center gap-2 text-[22px] font-bold tracking-tight">
            <span className="num">{e.entryNo}</span>
            {e.reversalOf && <Badge tone="info">Reversal</Badge>}
            {e.reversedBy && <Badge tone="neutral">Reversed</Badge>}
          </h2>
          <p className="mt-1 text-[13.5px] text-graphite">{e.description}</p>
        </div>
        {canReverse && (
          <ActionButton url={`/api/accounting/journal/${e.id}/reverse`} prompt="Why is this journal being reversed? It will be cancelled by an equal and opposite entry dated today." variant="danger">
            Reverse journal
          </ActionButton>
        )}
      </div>

      <ApprovalNotices approvals={approvals} />
      {e.reversedBy && (
        <Notice tone="info" title="This entry has been reversed">
          It is cancelled by{" "}
          <Link href={`/accounting/journal/${e.reversedBy.id}`} className="underline">
            {e.reversedBy.entryNo}
          </Link>
          . Both stay in the ledger for the audit trail.
        </Notice>
      )}
      {e.sourceType !== "manual" && !e.reversalOf && (
        <Notice title="Posted automatically">
          This entry comes from a {sourceLabel.toLowerCase()}. To correct it, change or void the source record; the ledger then posts the difference. Posted entries are never edited.
        </Notice>
      )}

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Lines" />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Memo</th>
                  <th className="r">Debit</th>
                  <th className="r">Credit</th>
                </tr>
              </thead>
              <tbody>
                {e.lines.map((l) => (
                  <tr key={l.id}>
                    <td className="min-w-[200px]">
                      <Link href={`/accounting/journal?account=${l.code}&period=custom&from=2000-01-01&to=${e.date}`} className="hover:underline">
                        <span className="num font-semibold">{l.code}</span> {l.name}
                      </Link>
                      {l.reconciled && (
                        <div className="mt-1">
                          <Badge tone="positive">Reconciled to bank</Badge>
                        </div>
                      )}
                    </td>
                    <td className="text-[12.5px] text-graphite">
                      {l.description ?? ""}
                      {l.supplier && <div className="text-[11.5px] text-mist">Supplier: {l.supplier}</div>}
                      {l.taxCode && <div className="text-[11.5px] text-mist">Tax code {l.taxCode}</div>}
                    </td>
                    <td className="r num">{l.debit ? formatMYR(l.debit) : ""}</td>
                    <td className="r num">{l.credit ? formatMYR(l.credit) : ""}</td>
                  </tr>
                ))}
                <tr className="bg-paper font-bold">
                  <td>Total</td>
                  <td />
                  <td className="r num">{formatMYR(debit)}</td>
                  <td className="r num">{formatMYR(credit)}</td>
                </tr>
              </tbody>
            </Table>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Details" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Entry date", value: formatDate(e.date) },
                {
                  label: "Source",
                  value: href ? (
                    <Link href={href} className="hover:underline">
                      {sourceLabel}
                      {e.orderNumber ? ` ${e.orderNumber}` : ""}
                    </Link>
                  ) : (
                    <>
                      {sourceLabel}
                      {e.sourceType === "manual" && e.sourceId ? ` ${e.sourceId}` : ""}
                    </>
                  ),
                },
                ...(e.sourceEvent !== "main" ? [{ label: "Posting event", value: <span className="num text-[12.5px]">{e.sourceEvent}</span> }] : []),
                ...(e.reversalOf
                  ? [
                      {
                        label: "Reverses",
                        value: (
                          <Link href={`/accounting/journal/${e.reversalOf.id}`} className="hover:underline">
                            {e.reversalOf.entryNo}
                          </Link>
                        ),
                      },
                    ]
                  : []),
                { label: "Posted by", value: e.user ?? "System (automatic)" },
                { label: "Posted at", value: formatDateTime(e.createdAt) },
              ]}
            />
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
