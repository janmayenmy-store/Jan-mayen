import Link from "next/link";
import { Plus } from "lucide-react";
import { BarList } from "@/components/charts/kpi";
import { ActionButton } from "@/components/forms/action-button";
import { PendingApprovals } from "@/components/accounting/approval-notice";
import { listApprovals } from "@/lib/services/approvals";
import { PeriodFilter, SearchBox, SelectFilter } from "@/components/forms/filters";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, CardHeader, EmptyState, LinkButton, Pagination, Table } from "@/components/ui";
import { DraftsCard } from "@/components/drafts-card";
import { requireUser } from "@/lib/auth/session";
import { listDrafts } from "@/lib/services/drafts";
import { can } from "@/lib/auth/rbac";
import { formatDate, formatPeriod, parsePeriod } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { expenseCategoryOptions, listExpenses } from "@/lib/services/accounting-queries";
import { expensesByCategory } from "@/lib/services/analytics/finance";

export const metadata = { title: "Expenses" };

export default async function ExpensesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "mtd");
  const page = pageNumber(params);
  const [data, categories, byCategory, pendingAll] = await Promise.all([
    listExpenses({ from: period.start, to: period.end, category: params.category, status: params.status, q: params.q, page }),
    expenseCategoryOptions(),
    expensesByCategory(period),
    listApprovals({ status: "pending" }),
  ]);
  const pending = pendingAll.filter((a) => a.documentType === "expense" || a.documentType === "expense_void");
  const voidWaiting = new Set(pending.filter((a) => a.documentType === "expense_void").map((a) => a.documentId));
  const manage = can(user.role, "accounting.manage");
  const drafts = manage ? await listDrafts(user, "expense") : [];
  const qs = new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to, category: params.category, status: params.status, q: params.q }).filter(([, v]) => v) as [string, string][]).toString();
  const marketing = byCategory.filter((c) => c.isMarketing).reduce((a, c) => a + c.amount, 0);
  const total = byCategory.reduce((a, c) => a + c.amount, 0);

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <PeriodFilter basePath="/accounting/expenses" params={params} preset={period.preset} start={period.start} end={period.end} />
          <SelectFilter basePath="/accounting/expenses" params={params} name="category" label="Category" emptyLabel="All categories" options={categories} />
          <SelectFilter basePath="/accounting/expenses" params={params} name="status" label="Status" options={[{ value: "posted", label: "Posted" }, { value: "void", label: "Void" }]} />
          <SearchBox basePath="/accounting/expenses" params={params} placeholder="Expense no., payee, description" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <ExportLinks href={`/api/accounting/expenses/export?${qs}`} />
          <LinkButton href="/accounting/expense-categories">Categories</LinkButton>
          {manage && (
            <LinkButton href="/accounting/expenses/new" variant="primary">
              <Plus size={15} aria-hidden /> Record expense
            </LinkButton>
          )}
        </div>
      </div>

      <PendingApprovals approvals={pending} />

      <DraftsCard
        drafts={drafts}
        title="Expense drafts"
        continueHref={(id) => `/accounting/expenses/new?draft=${id}`}
        deleteUrl={(id) => `/api/accounting/expenses/drafts/${id}`}
      />

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardBody className="p-0">
            {data.rows.length === 0 ? (
              <EmptyState
                title="No expenses"
                description="Record running costs here: advertising, subscriptions, rent, courier bills, packaging. Staff claims appear here once paid or included in an approved payroll run. Supplier stock invoices, salaries and gateway fees post from their own screens."
              />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Expense</th>
                    <th>Category</th>
                    <th>Paid</th>
                    <th className="r">Total</th>
                    <th aria-label="Actions" />
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((e) => (
                    <tr key={e.id} className={e.status === "void" ? "opacity-60" : undefined}>
                      <td className="min-w-[220px]">
                        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                          {e.journalId ? (
                            <Link href={`/accounting/journal/${e.journalId}`} className="num whitespace-nowrap font-semibold hover:underline">
                              {e.expenseNo}
                            </Link>
                          ) : (
                            <span className="num whitespace-nowrap font-semibold">{e.expenseNo}</span>
                          )}
                          {e.status === "void" && <Badge tone="neutral">Void</Badge>}
                          {e.kind === "claim" && <Badge tone="info">Staff claim</Badge>}
                        </div>
                        <div className="text-[12.5px] text-graphite">{e.description}</div>
                        <div className="text-[11.5px] text-mist">
                          {formatDate(e.date)}
                          {e.payee ? ` · ${e.payee}` : ""}
                          {e.reference ? ` · ${e.reference}` : ""}
                        </div>
                      </td>
                      <td>
                        {e.category}
                        <div className="text-[11.5px] text-mist">
                          {e.accountCode}
                          {e.isMarketing ? " · marketing" : ""}
                        </div>
                      </td>
                      <td className="whitespace-nowrap">
                        {e.paidBy}
                        {e.bank && <div className="text-[11.5px] text-mist">{e.kind === "claim" && e.paymentMethod === "claim_payroll" ? `Payroll ${e.bank}` : e.bank}</div>}
                      </td>
                      <td className="r num">
                        {formatMYR(e.total)}
                        {e.tax > 0 && <div className="text-[11.5px] text-mist">incl. {formatMYR(e.tax)} tax</div>}
                      </td>
                      <td className="r">
                        {e.kind === "claim" && (
                          <Link href="/hr/claims" className="text-[12px] font-semibold text-graphite hover:text-ink hover:underline">
                            In HR claims
                          </Link>
                        )}
                        {e.kind === "expense" && manage && e.status === "posted" && voidWaiting.has(e.id) && <span className="text-[11.5px] text-caution">Void waiting for approval</span>}
                        {e.kind === "expense" && manage && e.status === "posted" && !voidWaiting.has(e.id) && (
                          <ActionButton url={`/api/accounting/expenses/${e.id}/void`} prompt={`Void ${e.expenseNo}? Its posting will be reversed. Give a reason:`} size="sm" variant="ghost">
                            Void
                          </ActionButton>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="By category" description={`${formatPeriod(period)} · ${formatMYR(total)} posted${marketing ? `, ${formatMYR(marketing)} marketing` : ""}`} />
          <CardBody>
            <BarList items={byCategory.map((c) => ({ label: c.category, value: c.amount, href: hrefForCategory(categories, c.category, qs), sub: `${c.account} · ${c.count} expense${c.count === 1 ? "" : "s"}` }))} format={formatMYR} emptyText="No posted expenses in this period." />
            <p className="mt-4 text-[11.5px] text-mist">Totals include purchase tax, which is not recoverable and is posted with the expense.</p>
          </CardBody>
        </Card>
      </div>
      <Pagination base="/accounting/expenses" params={params} page={data.page} pageSize={data.pageSize} total={data.total} />
    </div>
  );
}

function hrefForCategory(categories: { value: string; name: string }[], name: string, qs: string) {
  const id = categories.find((c) => c.name === name)?.value;
  if (!id) return undefined;
  const p = new URLSearchParams(qs);
  p.set("category", id);
  return `/accounting/expenses?${p}`;
}
