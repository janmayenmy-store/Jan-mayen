import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, Table } from "@/components/ui";
import { DraftsCard } from "@/components/drafts-card";
import { requireUser } from "@/lib/auth/session";
import { getDraft, listDrafts } from "@/lib/services/drafts";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { bankOptions, directPayableClaims, employeeOptions, expenseCategoryOptions, listClaims } from "@/lib/services/hr-queries";

export const metadata = { title: "Expense claims" };

const tone = (s: string) => (s === "paid" ? "positive" : s === "approved" ? "info" : s === "submitted" ? "caution" : s === "rejected" ? "negative" : "neutral");

export default async function ClaimsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("hr.view");
  const params = await readParams(searchParams);
  const manage = can(user.role, "hr.manage");
  const approve = can(user.role, "hr.approve");
  const payer = can(user.role, "payroll.approve");
  const [rows, emps, cats, banks, payable, hr] = await Promise.all([
    listClaims({ status: params.status, employeeId: params.employee }),
    employeeOptions({ activeOnly: false }),
    expenseCategoryOptions(),
    bankOptions(),
    payer ? directPayableClaims() : Promise.resolve([]),
    getSettings("hr"),
  ]);
  const [drafts, draft] = manage
    ? await Promise.all([listDrafts(user, "hr_claim"), params.draft ? getDraft(user, "hr_claim", params.draft) : Promise.resolve(null)])
    : [[], null];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2">
        <SelectFilter basePath="/hr/claims" params={params} name="status" label="Status" options={["submitted", "approved", "paid", "rejected", "cancelled"].map((v) => ({ value: v, label: label(v) }))} />
        <SelectFilter basePath="/hr/claims" params={params} name="employee" label="All employees" options={emps.map((e) => ({ value: e.id, label: e.label }))} />
        <p className="ml-auto text-[12.5px] text-mist">
          {hr.claimsViaPayroll ? "Approved claims are reimbursed in the next payroll run, or can be paid directly below." : "Approved claims are paid directly from a bank account."}
        </p>
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No claims" description="Employees submit claims in My HR; HR can also record them here." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Claim</th>
                  <th>Employee</th>
                  <th>Date</th>
                  <th>Category</th>
                  <th>Description</th>
                  <th className="r">Amount</th>
                  <th>Status</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {rows.map((c) => (
                  <tr key={c.id}>
                    <td className="num">{c.claimNo}</td>
                    <td>
                      <Link href={`/hr/employees/${c.employeeId}`} className="hover:underline">
                        {c.employee}
                      </Link>
                    </td>
                    <td className="num">{formatDate(c.expenseDate)}</td>
                    <td>{c.category}</td>
                    <td className="max-w-[260px] text-[12.5px] text-graphite">
                      {c.description}
                      {c.receiptRef && <div className="text-mist">Receipt: {c.receiptRef}</div>}
                      {c.decisionNote && <div className="text-mist">Note: {c.decisionNote}</div>}
                    </td>
                    <td className="r num">{formatMYR(c.amount)}</td>
                    <td>
                      <Badge tone={tone(c.status)}>{label(c.status)}</Badge>
                      {c.runNo && (
                        <div className="text-[11.5px] text-mist">
                          <Link href={`/hr/payroll/${c.payrollRunId}`} className="hover:underline">
                            {c.status === "paid" ? "Paid in" : "In"} {c.runNo}
                          </Link>
                        </div>
                      )}
                      {c.paidVia === "direct" && <div className="text-[11.5px] text-mist">Paid directly</div>}
                    </td>
                    <td className="r whitespace-nowrap">
                      {c.status === "submitted" && approve && (c.employeeUserId === user.id || c.createdBy === user.id) && (
                        <span className="text-[12px] text-mist">{c.employeeUserId === user.id ? "Your claim" : "You recorded it: another approver decides"}</span>
                      )}
                      {c.status === "submitted" && approve && c.employeeUserId !== user.id && c.createdBy !== user.id && (
                        <span className="inline-flex gap-1.5">
                          <ActionButton url={`/api/hr/claims/${c.id}`} body={{ action: "approve" }} size="sm" variant="primary">
                            Approve
                          </ActionButton>
                          <ActionButton url={`/api/hr/claims/${c.id}`} body={{ action: "reject" }} size="sm" prompt="Reason for rejecting" promptField="note">
                            Reject
                          </ActionButton>
                        </span>
                      )}
                      {(c.status === "submitted" || (c.status === "approved" && (!c.payrollRunId || c.runStatus === "draft"))) && manage && (
                        <ActionButton
                          url={`/api/hr/claims/${c.id}`}
                          body={{ action: "cancel" }}
                          size="sm"
                          variant="ghost"
                          prompt={c.payrollRunId ? `Cancel ${c.claimNo}? It will be taken out of draft payroll run ${c.runNo} and that employee's pay recalculated. Reason (optional):` : `Cancel ${c.claimNo}? Reason (optional):`}
                          promptField="reason"
                        >
                          Cancel
                        </ActionButton>
                      )}
                      {c.status === "approved" && c.payrollRunId && c.runStatus !== "draft" && manage && (
                        <span className="block max-w-[220px] whitespace-normal text-[11.5px] text-mist">Paid with approved run {c.runNo}: correct it with a deduction in a later run</span>
                      )}
                      {c.status === "paid" && c.paidVia === "direct" && payer && (
                        <span className="inline-flex gap-1.5">
                          <ActionButton
                            url={`/api/hr/claims/${c.id}`}
                            body={{ action: "reverse" }}
                            size="sm"
                            variant="ghost"
                            prompt="Reverse this payment because it did not go through (wrong account, failed transfer)? The claim stays approved, to be paid again. Reason:"
                            promptField="reason"
                          >
                            Reverse payment
                          </ActionButton>
                          <ActionButton
                            url={`/api/hr/claims/${c.id}`}
                            body={{ action: "reverse", cancel: true }}
                            size="sm"
                            variant="ghost"
                            prompt="The claim is invalid: reverse the payment and cancel the claim? Reason:"
                            promptField="reason"
                          >
                            Reverse &amp; cancel claim
                          </ActionButton>
                        </span>
                      )}
                      {c.status === "paid" && c.paidVia === "payroll" && manage && (
                        <span className="block max-w-[220px] whitespace-normal text-[11.5px] text-mist">Paid with payroll: correct it with a deduction in a later run</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <DraftsCard
        drafts={drafts}
        title="Your claim drafts"
        description="Only you can see these. They are not sent for approval or paid until you submit them."
        continueHref={(id) => `/hr/claims?draft=${id}`}
        deleteUrl={(id) => `/api/hr/claims/drafts/${id}`}
        employees={new Map(emps.map((e) => [e.id, e.label]))}
      />
      <div className="grid gap-5 lg:grid-cols-2">
        {manage && (
          <Card>
            <CardHeader
              title={draft ? "Continue claim draft" : "Record a claim"}
              description="For receipts handed in on paper. Employees with a login can submit their own in My HR. A draft is kept for you only, and is not sent for approval until you submit it."
            />
            <CardBody>
              {params.draft && !draft && <p className="mb-3 text-[12.5px] text-caution">That draft was not found: it may have been submitted or deleted.</p>}
              <EntityForm
                key={draft?.id ?? "new"}
                url="/api/hr/claims"
                submitLabel="Submit claim"
                initial={draft ? draft.data : { expenseDate: localDate() }}
                draft={{ url: "/api/hr/claims/drafts", id: draft?.id, redirect: "/hr/claims" }}
                redirectTemplate={draft ? "/hr/claims" : undefined}
                fields={[
                  { name: "employeeId", label: "Employee", type: "select", required: true, options: emps.map((e) => ({ value: e.id, label: e.label })), span: 2 },
                  { name: "expenseDate", label: "Expense date", type: "date", required: true },
                  { name: "categoryId", label: "Category", type: "select", required: true, options: cats },
                  { name: "description", label: "Description", required: true, span: 2 },
                  { name: "amount", label: "Amount (RM)", type: "money", required: true, min: 0 },
                  { name: "receiptRef", label: "Receipt reference" },
                ]}
              />
            </CardBody>
          </Card>
        )}
        {payer && (
          <Card>
            <CardHeader title="Pay a claim directly" description="Posts the expense against the bank account. Claims already included in a payroll run are not listed." />
            <CardBody>
              {payable.length === 0 ? (
                <p className="text-[13px] text-mist">No approved claims waiting for direct payment.</p>
              ) : (
                <PayClaimForm claims={payable} banks={banks} />
              )}
            </CardBody>
          </Card>
        )}
      </div>
    </div>
  );
}

function PayClaimForm({ claims, banks }: { claims: { value: string; label: string }[]; banks: { value: string; label: string }[] }) {
  return (
    <div className="space-y-4">
      {claims.map((c) => (
        <details key={c.value} className="rounded-[18px] bg-white p-4">
          <summary className="cursor-pointer text-[13px] font-semibold text-ink">{c.label}</summary>
          <div className="mt-4">
            <EntityForm
              url={`/api/hr/claims/${c.value}`}
              extra={{ action: "pay" }}
              submitLabel="Record payment"
              initial={{ date: localDate(), bankAccountId: banks[0]?.value }}
              fields={[
                { name: "date", label: "Payment date", type: "date", required: true },
                { name: "bankAccountId", label: "Paid from", type: "select", required: true, options: banks },
              ]}
            />
          </div>
        </details>
      ))}
    </div>
  );
}
