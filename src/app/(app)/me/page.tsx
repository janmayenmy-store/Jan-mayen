import Link from "next/link";
import { Download } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, Notice, PageHeader, Table } from "@/components/ui";
import { DraftsCard } from "@/components/drafts-card";
import { requireUser } from "@/lib/auth/session";
import { getDraft, listDrafts } from "@/lib/services/drafts";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { employeeForUser, leaveBalances } from "@/lib/services/hr";
import { employeePayslips, expenseCategoryOptions, leaveTypeOptions, listClaims, listLeave, payrollYears } from "@/lib/services/hr-queries";
import { periodLabel } from "@/lib/services/payroll/payroll";

export const metadata = { title: "My HR" };

const leaveTone = (s: string) => (s === "approved" ? "positive" : s === "pending" ? "caution" : s === "rejected" ? "negative" : "neutral");
const claimTone = (s: string) => (s === "paid" ? "positive" : s === "approved" ? "info" : s === "submitted" ? "caution" : s === "rejected" ? "negative" : "neutral");

export default async function MyHrPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("self.service");
  const params = await readParams(searchParams);
  const emp = await employeeForUser(user.id);
  const header = <PageHeader title="My HR" description="Your leave, expense claims, payslips and EA statements." />;
  if (!emp) {
    return (
      <>
        {header}
        <Notice tone="info" title="Your login is not linked to an employee record">
          Ask HR to link your user account on your employee record. Leave, claims and payslips appear here once it is linked.
        </Notice>
      </>
    );
  }
  const thisYear = Number(localDate().slice(0, 4));
  const year = Number(params.year) || thisYear;
  const [balances, leave, claims, slips, types, cats, years] = await Promise.all([
    leaveBalances(emp.id, year),
    listLeave({ employeeId: emp.id, year }),
    listClaims({ employeeId: emp.id, limit: 50 }),
    employeePayslips(emp.id),
    leaveTypeOptions(),
    expenseCategoryOptions(),
    payrollYears(emp.id),
  ]);
  const eligibleTypes = types.filter((t) => !t.gender || !emp.gender || t.gender === emp.gender);
  const [drafts, draft] = await Promise.all([listDrafts(user, "my_claim"), params.draft ? getDraft(user, "my_claim", params.draft) : Promise.resolve(null)]);

  return (
    <>
      {header}
      <div className="space-y-6">
        <Card>
          <CardBody>
            <DefinitionList
              items={[
                { label: "Name", value: emp.fullName },
                { label: "Employee no.", value: emp.employeeNo },
                { label: "Position", value: [emp.position, emp.department].filter(Boolean).join(", ") || "—" },
                { label: "Joined", value: formatDate(emp.hireDate) },
              ]}
            />
            <p className="mt-4 text-[12px] text-mist">If any of your personal, bank or tax details have changed, tell HR so payroll and your EA statement stay correct.</p>
          </CardBody>
        </Card>

        <Card>
          <CardHeader
            title={`Leave balances ${year}`}
            actions={
              <span className="flex gap-3 text-[12.5px] font-semibold">
                <Link href={`/me?year=${year - 1}`} className="text-mist hover:text-ink">
                  ← {year - 1}
                </Link>
                {year < thisYear + 1 && (
                  <Link href={`/me?year=${year + 1}`} className="text-mist hover:text-ink">
                    {year + 1} →
                  </Link>
                )}
              </span>
            }
          />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Leave type</th>
                  <th className="r">Entitled</th>
                  <th className="r">Adjustments</th>
                  <th className="r">Taken</th>
                  <th className="r">Pending</th>
                  <th className="r">Available</th>
                </tr>
              </thead>
              <tbody>
                {balances.map((b) => (
                  <tr key={b.typeId}>
                    <td>
                      {b.name}
                      {!b.paid && <span className="ml-2 text-[11.5px] text-mist">unpaid</span>}
                    </td>
                    <td className="r num">{b.entitled === null ? "—" : formatNumber(b.entitled)}</td>
                    <td className="r num">{b.adjustments ? formatNumber(b.adjustments) : "—"}</td>
                    <td className="r num">{formatNumber(b.approved)}</td>
                    <td className="r num">{b.pending ? formatNumber(b.pending) : "—"}</td>
                    <td className="r num font-semibold">{b.available === null ? "—" : formatNumber(b.available)}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>

        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="Apply for leave" description="Days are counted on working days, excluding public holidays. Your request goes to HR for approval." />
            <CardBody>
              <EntityForm
                url="/api/me/leave"
                submitLabel="Send request"
                fields={[
                  { name: "leaveTypeId", label: "Leave type", type: "select", required: true, options: eligibleTypes.map((t) => ({ value: t.id, label: t.name })) },
                  { name: "halfDay", label: "Half day", type: "select", options: [{ value: "am", label: "Morning" }, { value: "pm", label: "Afternoon" }] },
                  { name: "startDate", label: "From", type: "date", required: true },
                  { name: "endDate", label: "To", type: "date", required: true },
                  { name: "reason", label: "Reason", type: "textarea", span: 2 },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader
              title={draft ? "Continue your claim draft" : "Submit an expense claim"}
              description="Keep the original receipt; HR may ask for it before approving. Not ready yet? Save it as a draft: only you can see it, and HR gets nothing until you submit."
            />
            <CardBody>
              {params.draft && !draft && <p className="mb-3 text-[12.5px] text-caution">That draft was not found: it may have been submitted or deleted.</p>}
              <EntityForm
                key={draft?.id ?? "new"}
                url="/api/me/claims"
                submitLabel="Submit claim"
                initial={draft ? draft.data : { expenseDate: localDate() }}
                draft={{ url: "/api/me/claims/drafts", id: draft?.id, redirect: "/me" }}
                redirectTemplate={draft ? "/me" : undefined}
                fields={[
                  { name: "expenseDate", label: "Expense date", type: "date", required: true },
                  { name: "categoryId", label: "Category", type: "select", required: true, options: cats },
                  { name: "description", label: "What was it for?", required: true, span: 2 },
                  { name: "amount", label: "Amount (RM)", type: "money", required: true, min: 0 },
                  { name: "receiptRef", label: "Receipt no." },
                ]}
              />
            </CardBody>
          </Card>
        </div>

        <DraftsCard
          drafts={drafts}
          title="My claim drafts"
          description="Only you can see these. HR gets nothing until you submit."
          continueHref={(id) => `/me?draft=${id}`}
          deleteUrl={(id) => `/api/me/claims/drafts/${id}`}
        />

        <Card>
          <CardHeader title={`My leave ${year}`} />
          <CardBody className="p-0">
            {leave.length === 0 ? (
              <EmptyState title="No leave this year" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Type</th>
                    <th>Dates</th>
                    <th className="r">Days</th>
                    <th>Status</th>
                    <th>Note</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {leave.map((r) => (
                    <tr key={r.id}>
                      <td>{r.type}</td>
                      <td className="num">
                        {formatDate(r.startDate)}
                        {r.endDate !== r.startDate && ` – ${formatDate(r.endDate)}`}
                        {r.halfDay && ` (${r.halfDay.toUpperCase()})`}
                      </td>
                      <td className="r num">{formatNumber(r.days)}</td>
                      <td>
                        <Badge tone={leaveTone(r.status)}>{label(r.status)}</Badge>
                      </td>
                      <td className="max-w-[260px] text-[12.5px] text-graphite">{r.decisionNote ?? r.reason ?? "—"}</td>
                      <td className="r">
                        {(r.status === "pending" || (r.status === "approved" && r.startDate > localDate())) && (
                          <ActionButton url={`/api/me/leave/${r.id}`} size="sm" variant="ghost" confirm="Cancel this leave request?">
                            Cancel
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
          <CardHeader title="My claims" />
          <CardBody className="p-0">
            {claims.length === 0 ? (
              <EmptyState title="No claims yet" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Claim</th>
                    <th>Date</th>
                    <th>Description</th>
                    <th className="r">Amount</th>
                    <th>Status</th>
                    <th />
                  </tr>
                </thead>
                <tbody>
                  {claims.map((c) => (
                    <tr key={c.id}>
                      <td className="num">{c.claimNo}</td>
                      <td className="num">{formatDate(c.expenseDate)}</td>
                      <td className="max-w-[300px] text-[12.5px]">
                        {c.category}: {c.description}
                        {c.decisionNote && <div className="text-mist">Note: {c.decisionNote}</div>}
                      </td>
                      <td className="r num">{formatMYR(c.amount)}</td>
                      <td>
                        <Badge tone={claimTone(c.status)}>{label(c.status)}</Badge>
                        {c.status === "approved" && c.runNo && <div className="text-[11.5px] text-mist">With {c.runNo} salary</div>}
                      </td>
                      <td className="r">
                        {c.status === "submitted" && (
                          <ActionButton url={`/api/me/claims/${c.id}`} size="sm" variant="ghost" confirm="Withdraw this claim?">
                            Withdraw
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

        <div className="grid gap-5 lg:grid-cols-[1.5fr_1fr]">
          <Card>
            <CardHeader title="Payslips" description="Available once payroll for the month is approved." />
            <CardBody className="p-0">
              {slips.length === 0 ? (
                <EmptyState title="No payslips yet" />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Pay date</th>
                      <th className="r">Gross</th>
                      <th className="r">Net pay</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {slips.map((s) => (
                      <tr key={s.itemId}>
                        <td>{periodLabel(s.year, s.month)}</td>
                        <td className="num">{formatDate(s.payDate)}</td>
                        <td className="r num">{formatMYR(s.gross)}</td>
                        <td className="r num font-semibold">{formatMYR(s.net)}</td>
                        <td className="r">
                          <a href={`/api/payroll/payslips/${s.itemId}`} className="inline-flex items-center gap-1 text-[12.5px] font-semibold text-ink hover:underline">
                            <Download size={13} aria-hidden /> PDF
                          </a>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="EA statements" description="Yearly remuneration statement for your tax return (Form BE), from approved payroll." />
            <CardBody>
              {years.length === 0 ? (
                <p className="text-[13px] text-mist">None yet.</p>
              ) : (
                <ul className="space-y-2">
                  {years.map((y) => (
                    <li key={y}>
                      <a href={`/api/me/ea?year=${y}`} className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-ink hover:underline">
                        <Download size={14} aria-hidden /> EA {y}
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </CardBody>
          </Card>
        </div>
      </div>
    </>
  );
}
