import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { BankImport } from "@/components/accounting/bank-import";
import { BookLineForm } from "@/components/accounting/book-line-form";
import { KpiCard } from "@/components/charts/kpi";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Table, Tabs } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { cn } from "@/lib/cn";
import { db, schema } from "@/lib/db";
import { formatDate, formatDateTime } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { reconciliationSuggestions, reconciliationSummary } from "@/lib/services/accounting";
import { accountOptions, statementLines, unreconciledLedgerLines } from "@/lib/services/accounting-queries";

export const metadata = { title: "Bank reconciliation" };

const TABS = ["unmatched", "matched", "excluded", "ledger"] as const;
type Tab = (typeof TABS)[number];

/** A starting account for booking, from the statement text. The user always confirms it. */
function suggestAccount(description: string, amount: number) {
  if (amount > 0 && /stripe|ipay88|billplz|senangpay|razer|molpay|payex|shopify|paypal|fiuu|curlec|atome|grabpay/i.test(description)) return "1020";
  if (amount < 0 && /charge|fee|commission|stamp duty|service tax/i.test(description)) return "6800";
  return undefined;
}

export default async function BankReconciliationPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await readParams(searchParams);
  const tab: Tab = TABS.includes(sp.tab as Tab) ? (sp.tab as Tab) : "unmatched";
  const [bank] = await db().select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, id)).limit(1);
  if (!bank) notFound();
  const manage = can(user.role, "accounting.manage");
  const [summary, lines, suggestions, ledger, accounts] = await Promise.all([
    reconciliationSummary(id),
    tab === "ledger" ? Promise.resolve([]) : statementLines(id, tab),
    tab === "unmatched" ? reconciliationSuggestions(id) : Promise.resolve(new Map()),
    tab === "ledger" ? unreconciledLedgerLines(id) : Promise.resolve([]),
    manage && tab === "unmatched" ? accountOptions() : Promise.resolve([]),
  ]);
  const bookAccounts = accounts.filter((a) => a.value !== summary.account.code).map((a) => ({ value: a.value, label: a.label }));
  const diff = summary.statementBalance === null ? null : Math.round((summary.statementBalance - summary.ledgerBalance) * 100) / 100;
  const tabLabel: Record<Tab, string> = {
    unmatched: `To reconcile (${summary.unmatchedStatementLines})`,
    matched: "Reconciled",
    excluded: "Excluded",
    ledger: `Ledger only (${summary.unmatchedLedgerLines})`,
  };

  return (
    <div className="space-y-6">
      <div>
        <Link href="/accounting/bank" className="text-[12.5px] text-mist hover:text-ink">
          ← Bank accounts
        </Link>
        <h2 className="mt-1 flex flex-wrap items-center gap-2 text-[22px] font-bold tracking-tight">
          {bank.name}
          {!bank.isActive && <Badge tone="neutral">Inactive</Badge>}
        </h2>
        <div className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-[13px] text-graphite">
            Ledger account {summary.account.code}
            {bank.bankName ? ` · ${bank.bankName}` : ""}
            {bank.accountNoMasked ? ` · ${bank.accountNoMasked}` : ""}
          </p>
          <LinkButton href={`/accounting/bank/${id}/statement`}>Reconciliation statement</LinkButton>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <KpiCard label="Ledger balance" value={formatMYR(summary.ledgerBalance)} hint={`Posted entries to ${formatDate(summary.asOf)}`} />
        <KpiCard label="Latest statement balance" value={summary.statementBalance === null ? "—" : formatMYR(summary.statementBalance)} hint={summary.statementBalance === null ? "Import a statement with a balance column" : "From the most recent imported line"} />
        <KpiCard
          label="Difference"
          value={diff === null ? "—" : formatMYR(diff)}
          hint={diff === null ? "Needs a statement balance" : Math.abs(diff) < 0.01 ? "Statement and ledger agree" : "Explained by unreconciled items on either side"}
        />
        <KpiCard label="Unreconciled" value={`${summary.unmatchedStatementLines} / ${summary.unmatchedLedgerLines}`} hint={`Statement lines (${formatMYR(summary.unmatchedStatementAmount)}) / ledger lines`} />
      </div>

      {manage && (
        <Card>
          <details>
            <summary className="cursor-pointer list-none px-6 py-5 text-[15px] font-semibold">Import a statement</summary>
            <CardBody className="pt-0">
              <BankImport bankAccountId={id} />
            </CardBody>
          </details>
        </Card>
      )}

      <Tabs tabs={TABS.map((t) => ({ id: t, label: tabLabel[t], href: `/accounting/bank/${id}?tab=${t}` }))} active={tab} />

      {tab === "ledger" ? (
        <Card>
          <CardHeader title="Posted to this account, not on any imported statement" description="Payments not yet cleared, payouts in transit, or entries that do not belong on this account." />
          <CardBody className="p-0">
            {ledger.length === 0 ? (
              <EmptyState title="Nothing outstanding" description="Every ledger line on this account is matched to a statement line." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Entry</th>
                    <th>Description</th>
                    <th className="r">Amount</th>
                  </tr>
                </thead>
                <tbody>
                  {ledger.map((l) => (
                    <tr key={l.id}>
                      <td className="whitespace-nowrap">
                        <Link href={`/accounting/journal/${l.journalId}`} className="num font-semibold hover:underline">
                          {l.entryNo}
                        </Link>
                        <div className="text-[11.5px] text-mist">{formatDate(l.date)}</div>
                      </td>
                      <td>{l.description}</td>
                      <td className={cn("r num", l.amount < 0 && "text-negative")}>{formatMYR(l.amount)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      ) : (
        <Card>
          <CardBody className="p-0">
            {lines.length === 0 ? (
              <EmptyState
                title={tab === "unmatched" ? "Nothing to reconcile" : tab === "matched" ? "No reconciled lines yet" : "No excluded lines"}
                description={tab === "unmatched" ? "Import a statement to start. Each line is then matched to a ledger entry or booked as a new one." : undefined}
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Statement line</th>
                    <th className="r">Amount</th>
                    <th>{tab === "unmatched" ? "Match or book" : tab === "matched" ? "Ledger entry" : ""}</th>
                  </tr>
                </thead>
                <tbody>
                  {lines.map((l) => {
                    const cands = (suggestions.get(l.id) ?? []) as { journal_line_id: string; journal_id: string; entry_no: string; entry_date: string; description: string; days_apart: number }[];
                    return (
                      <tr key={l.id}>
                        <td className="num whitespace-nowrap align-top">{formatDate(l.date)}</td>
                        <td className="min-w-[220px] max-w-[380px] align-top">
                          {l.description}
                          {l.reference && <div className="text-[11.5px] text-mist">Ref {l.reference}</div>}
                          {l.balance !== null && <div className="text-[11.5px] text-mist">Balance {formatMYR(l.balance)}</div>}
                        </td>
                        <td className={cn("r num align-top font-semibold", l.amount < 0 && "text-negative")}>{formatMYR(l.amount)}</td>
                        <td className="min-w-[320px] align-top">
                          {tab === "unmatched" && (
                            <div className="space-y-2">
                              {cands.length > 0 ? (
                                <ul className="space-y-1.5">
                                  {cands.slice(0, 3).map((c) => (
                                    <li key={c.journal_line_id} className="flex flex-wrap items-center justify-between gap-2 rounded-[12px] bg-paper px-3 py-2">
                                      <span className="min-w-0 text-[12px]">
                                        <Link href={`/accounting/journal/${c.journal_id}`} className="num font-semibold hover:underline">
                                          {c.entry_no}
                                        </Link>{" "}
                                        {formatDate(c.entry_date)}
                                        {c.days_apart > 0 && <span className="text-mist"> · {c.days_apart}d apart</span>}
                                        <span className="block truncate text-mist">{c.description}</span>
                                      </span>
                                      {manage && (
                                        <ActionButton url={`/api/accounting/statement-lines/${l.id}`} body={{ action: "match", journalLineId: c.journal_line_id }} size="sm" variant="primary">
                                          Match
                                        </ActionButton>
                                      )}
                                    </li>
                                  ))}
                                </ul>
                              ) : (
                                <p className="text-[12px] text-mist">No ledger line with this amount within 7 days.</p>
                              )}
                              {manage && (
                                <div className="flex flex-wrap items-start gap-2">
                                  <details className="min-w-0 flex-1">
                                    <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Book as a new entry</summary>
                                    <BookLineForm lineId={l.id} amount={l.amount} description={l.description} accounts={bookAccounts} suggested={suggestAccount(l.description, l.amount)} />
                                  </details>
                                  <ActionButton url={`/api/accounting/statement-lines/${l.id}`} body={{ action: "exclude" }} size="sm" variant="ghost" confirm="Exclude this line from reconciliation? Use this for lines that are already accounted for elsewhere.">
                                    Exclude
                                  </ActionButton>
                                </div>
                              )}
                            </div>
                          )}
                          {tab === "matched" && (
                            <div className="text-[12.5px]">
                              {l.journalId ? (
                                <Link href={`/accounting/journal/${l.journalId}`} className="num font-semibold hover:underline">
                                  {l.entryNo}
                                </Link>
                              ) : (
                                "—"
                              )}
                              {l.journalDescription && <span className="block truncate text-mist">{l.journalDescription}</span>}
                              <span className="block text-[11px] text-mist">
                                {l.matchedBy ?? "—"} · {formatDateTime(l.matchedAt)}
                              </span>
                            </div>
                          )}
                          {manage && tab !== "unmatched" && (
                            <div className="mt-1">
                              <ActionButton url={`/api/accounting/statement-lines/${l.id}`} body={{ action: "unmatch" }} size="sm" variant="ghost">
                                Move back to reconcile
                              </ActionButton>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      )}
      {tab === "matched" && manage && (
        <Notice>Moving a line back un-reconciles it. An entry that was booked from the line stays in the ledger and is offered as a match again.</Notice>
      )}

      {manage && (
        <Card>
          <details>
            <summary className="cursor-pointer list-none px-6 py-5 text-[15px] font-semibold">Edit bank account</summary>
            <CardBody className="pt-0">
              <EntityForm
                url={`/api/accounting/bank-accounts/${id}`}
                method="PATCH"
                submitLabel="Save"
                initial={{ name: bank.name, bankName: bank.bankName ?? "", accountNoMasked: bank.accountNoMasked ?? "", isActive: bank.isActive }}
                fields={[
                  { name: "name", label: "Name", required: true },
                  { name: "bankName", label: "Bank" },
                  { name: "accountNoMasked", label: "Account number (last digits)" },
                  { name: "isActive", label: "Active", type: "checkbox" },
                ]}
              />
            </CardBody>
          </details>
        </Card>
      )}
    </div>
  );
}
