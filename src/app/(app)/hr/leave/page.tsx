import Link from "next/link";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { SelectFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { employeeOptions, holidays, leaveTypeOptions, listLeave } from "@/lib/services/hr-queries";

export const metadata = { title: "Leave" };

const tone = (s: string) => (s === "approved" ? "positive" : s === "pending" ? "caution" : s === "rejected" ? "negative" : "neutral");

export default async function LeavePage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("hr.view");
  const params = await readParams(searchParams);
  const year = Number(params.year) || Number(localDate().slice(0, 4));
  const manage = can(user.role, "hr.manage");
  const approve = can(user.role, "hr.approve");
  const [rows, pending, emps, types, hols] = await Promise.all([
    listLeave({ status: params.status, employeeId: params.employee, year }),
    approve ? listLeave({ status: "pending", limit: 100 }) : Promise.resolve([]),
    employeeOptions(),
    leaveTypeOptions(),
    holidays(year),
  ]);
  const years = Array.from({ length: 4 }, (_, i) => String(Number(localDate().slice(0, 4)) + 1 - i));

  return (
    <div className="space-y-6">
      {hols.length === 0 && (
        <Notice tone="caution" title={`No public holidays recorded for ${year}`}>
          Leave days are counted on working days excluding public holidays. Add the holidays your business observes in{" "}
          <Link href="/hr/setup#holidays" className="font-semibold underline">
            Setup
          </Link>
          ; the ERP does not assume a holiday calendar.
        </Notice>
      )}
      {approve && pending.length > 0 && (
        <Card>
          <CardHeader title={`Awaiting approval (${pending.length})`} description="You cannot decide your own requests, or requests you recorded for someone else." />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>Dates</th>
                  <th className="r">Days</th>
                  <th>Reason</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {pending.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/hr/employees/${r.employeeId}`} className="font-semibold hover:underline">
                        {r.employee}
                      </Link>
                    </td>
                    <td>
                      {r.type}
                      {!r.paid && <div className="text-[11.5px] text-negative">Unpaid — deducted in payroll</div>}
                    </td>
                    <td className="num">
                      {formatDate(r.startDate)}
                      {r.endDate !== r.startDate && ` – ${formatDate(r.endDate)}`}
                      {r.halfDay && ` (${r.halfDay.toUpperCase()})`}
                    </td>
                    <td className="r num">{formatNumber(r.days)}</td>
                    <td className="max-w-[260px] text-[12.5px] text-graphite">{r.reason ?? "—"}</td>
                    <td className="r whitespace-nowrap">
                      {r.employeeUserId === user.id || r.createdBy === user.id ? (
                        <span className="text-[12px] text-mist">{r.employeeUserId === user.id ? "Your request" : "You recorded it: another approver decides"}</span>
                      ) : (
                        <span className="inline-flex gap-1.5">
                          <ActionButton url={`/api/hr/leave/${r.id}`} body={{ action: "approve" }} size="sm" variant="primary">
                            Approve
                          </ActionButton>
                          <ActionButton url={`/api/hr/leave/${r.id}`} body={{ action: "reject" }} size="sm" prompt="Reason for rejecting (shown to the employee)" promptField="note">
                            Reject
                          </ActionButton>
                        </span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
        </Card>
      )}

      <div className="flex flex-wrap items-center gap-2">
        <SelectFilter basePath="/hr/leave" params={params} name="status" label="Status" options={["pending", "approved", "rejected", "cancelled"].map((v) => ({ value: v, label: label(v) }))} />
        <SelectFilter basePath="/hr/leave" params={params} name="employee" label="All employees" options={emps.map((e) => ({ value: e.id, label: e.label }))} />
        <SelectFilter basePath="/hr/leave" params={params} name="year" label={String(year)} options={years.filter((y) => y !== String(year)).map((y) => ({ value: y, label: y }))} />
      </div>
      <Card>
        <CardHeader title={`Leave ${year}`} />
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState title="No leave recorded" description="Requests made in My HR or recorded here appear in this list." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Type</th>
                  <th>Dates</th>
                  <th className="r">Days</th>
                  <th>Status</th>
                  <th>Note</th>
                  {manage && <th />}
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/hr/employees/${r.employeeId}`} className="hover:underline">
                        {r.employee}
                      </Link>
                    </td>
                    <td>{r.type}</td>
                    <td className="num">
                      {formatDate(r.startDate)}
                      {r.endDate !== r.startDate && ` – ${formatDate(r.endDate)}`}
                      {r.halfDay && ` (${r.halfDay.toUpperCase()})`}
                    </td>
                    <td className="r num">{formatNumber(r.days)}</td>
                    <td>
                      <Badge tone={tone(r.status)}>{label(r.status)}</Badge>
                    </td>
                    <td className="max-w-[240px] text-[12.5px] text-graphite">{r.decisionNote ?? r.reason ?? "—"}</td>
                    {manage && (
                      <td className="r">
                        {(r.status === "pending" || r.status === "approved") && (
                          <ActionButton url={`/api/hr/leave/${r.id}`} body={{ action: "cancel" }} size="sm" variant="ghost" confirm="Cancel this leave? Balances are restored.">
                            Cancel
                          </ActionButton>
                        )}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      {manage && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="Record leave for an employee" description="Days are counted from the work week and public holidays in Setup. The request still needs approval." />
            <CardBody>
              <EntityForm
                url="/api/hr/leave"
                submitLabel="Record leave"
                fields={[
                  { name: "employeeId", label: "Employee", type: "select", required: true, options: emps.map((e) => ({ value: e.id, label: e.label })), span: 2 },
                  { name: "leaveTypeId", label: "Leave type", type: "select", required: true, options: types.map((t) => ({ value: t.id, label: t.name })) },
                  { name: "halfDay", label: "Half day", type: "select", options: [{ value: "am", label: "Morning" }, { value: "pm", label: "Afternoon" }] },
                  { name: "startDate", label: "From", type: "date", required: true },
                  { name: "endDate", label: "To", type: "date", required: true },
                  { name: "reason", label: "Reason", type: "textarea", span: 2 },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="Adjust a balance" description="Opening balances, carry-forward or corrections. Use a negative number to remove days." />
            <CardBody className="space-y-6">
              <EntityForm
                url="/api/hr/leave/adjustments"
                submitLabel="Save adjustment"
                initial={{ year }}
                fields={[
                  { name: "employeeId", label: "Employee", type: "select", required: true, options: emps.map((e) => ({ value: e.id, label: e.label })), span: 2 },
                  { name: "leaveTypeId", label: "Leave type", type: "select", required: true, options: types.filter((t) => t.entitlement).map((t) => ({ value: t.id, label: t.name })) },
                  { name: "year", label: "Leave year", type: "number", required: true, min: 2000, max: 2100 },
                  { name: "days", label: "Days (+/−)", type: "number", step: "0.5", required: true },
                  { name: "reason", label: "Reason", required: true },
                ]}
              />
              <div className="border-t border-line pt-4">
                <p className="mb-3 text-[12.5px] text-mist">Carry unused balances from {year - 1} into {year}, up to each leave type&apos;s carry-forward limit. Safe to run more than once.</p>
                <ActionButton url="/api/hr/leave/carry-forward" body={{ fromYear: year - 1 }} confirm={`Carry forward unused ${year - 1} balances into ${year}?`}>
                  Carry forward {year - 1} → {year}
                </ActionButton>
              </div>
            </CardBody>
          </Card>
        </div>
      )}
    </div>
  );
}
