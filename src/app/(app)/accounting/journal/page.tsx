import Link from "next/link";
import { Plus } from "lucide-react";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, EmptyState, LinkButton, Notice, Pagination, Table } from "@/components/ui";
import { DraftsCard } from "@/components/drafts-card";
import { requireUser } from "@/lib/auth/session";
import { listDrafts } from "@/lib/services/drafts";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { accountOptions, journalSources, listJournal, SOURCE_LABEL, sourceHref } from "@/lib/services/accounting-queries";
import { listApprovals } from "@/lib/services/approvals";
import { PendingApprovals } from "@/components/accounting/approval-notice";

export const metadata = { title: "Journal" };

export default async function JournalPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const page = pageNumber(params);
  const [data, sources, accounts, pendingAll] = await Promise.all([
    listJournal({ from: period.start, to: period.end, source: params.source, account: params.account, q: params.q, page }),
    journalSources(),
    accountOptions(),
    listApprovals({ status: "pending" }),
  ]);
  const pending = pendingAll.filter((a) => a.documentType === "manual_journal" || a.documentType === "journal_reversal");
  const drafts = can(user.role, "accounting.manage") ? await listDrafts(user, "journal") : [];
  const account = params.account ? accounts.find((a) => a.value === params.account) : null;
  const qs = new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to, source: params.source, account: params.account, q: params.q }).filter(([, v]) => v) as [string, string][]).toString();
  const debitNature = account && (account.type === "asset" || account.type === "expense");
  const accountTotal = data.rows.reduce((a, r) => a + (r.accountNet ?? 0), 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter basePath="/accounting/journal" params={params} preset={period.preset} start={period.start} end={period.end} />
          <SelectFilter basePath="/accounting/journal" params={params} name="source" label="Source" emptyLabel="All sources" options={sources.map((s) => ({ value: s.value, label: `${SOURCE_LABEL[s.value] ?? s.value} (${s.count})` }))} />
          <SelectFilter basePath="/accounting/journal" params={params} name="account" label="Account" emptyLabel="All accounts" options={accounts.map((a) => ({ value: a.value, label: a.label }))} />
          <SearchBox basePath="/accounting/journal" params={params} placeholder="Entry no. or description" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLinks href={`/api/accounting/journal/export?${qs}`} />
          {can(user.role, "accounting.manage") && (
            <LinkButton href="/accounting/journal/new" variant="primary">
              <Plus size={15} aria-hidden /> Manual journal
            </LinkButton>
          )}
        </div>
      </div>

      <PendingApprovals approvals={pending} title="Journals waiting for approval" />

      <DraftsCard
        drafts={drafts}
        title="Journal drafts"
        description="Saved but not posted: not in the ledger or any report. A draft may still be unbalanced."
        continueHref={(id) => `/accounting/journal/new?draft=${id}`}
        deleteUrl={(id) => `/api/accounting/journal/drafts/${id}`}
      />

      {account && (
        <Notice title={`Entries touching ${account.label}`}>
          Movement on this account in {formatPeriod(period)}{data.total > data.rows.length ? " (this page)" : ""}: <span className="num font-semibold">{formatMYR(debitNature ? accountTotal : -accountTotal)}</span>{" "}
          {debitNature ? "net debit" : "net credit"}. The amount column shows each entry&apos;s effect on this account.
        </Notice>
      )}

      <Card>
        <CardBody className="p-0">
          {data.rows.length === 0 ? (
            <EmptyState title="No entries" description="Nothing was posted with these filters. Shopify orders, goods receipts, supplier invoices, payments, expenses, payroll and stock adjustments post here automatically." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Entry</th>
                  <th>Description</th>
                  <th>Source</th>
                  <th className="r">{account ? "Effect on account" : "Amount"}</th>
                </tr>
              </thead>
              <tbody>
                {data.rows.map((e) => {
                  const href = sourceHref(e.sourceType, e.sourceId, e.orderId);
                  const effect = e.accountNet === null ? null : debitNature ? e.accountNet : -e.accountNet;
                  return (
                    <tr key={e.id}>
                      <td className="min-w-[130px]">
                        <Link href={`/accounting/journal/${e.id}`} className="num font-semibold hover:underline">
                          {e.entryNo}
                        </Link>
                        <div className="whitespace-nowrap text-[11.5px] text-mist">{formatDate(e.date)}</div>
                      </td>
                      <td className="max-w-[420px]">
                        <span className="line-clamp-2">{e.description}</span>
                        {(e.isReversal || e.reversed) && (
                          <div className="mt-1 flex gap-1.5">
                            {e.isReversal && <Badge tone="info">Reversal</Badge>}
                            {e.reversed && <Badge tone="neutral">Reversed</Badge>}
                          </div>
                        )}
                      </td>
                      <td className="whitespace-nowrap">
                        {href ? (
                          <Link href={href} className="hover:underline">
                            {SOURCE_LABEL[e.sourceType] ?? e.sourceType}
                          </Link>
                        ) : (
                          (SOURCE_LABEL[e.sourceType] ?? e.sourceType)
                        )}
                        {e.user && <div className="text-[11.5px] text-mist">{e.user}</div>}
                      </td>
                      <td className="r num">{effect === null ? formatMYR(e.amount) : <span className={effect < 0 ? "text-negative" : undefined}>{formatMYR(effect)}</span>}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <Pagination base="/accounting/journal" params={params} page={data.page} pageSize={data.pageSize} total={data.total} />
    </div>
  );
}
