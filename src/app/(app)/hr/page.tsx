import Link from "next/link";
import { CalendarCheck, Inbox, Receipt, Users } from "lucide-react";
import { SearchBox, SelectFilter } from "@/components/forms/filters";
import { TileStat } from "@/components/charts/kpi";
import { Badge, Card, CardBody, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { hrOverview, listEmployees } from "@/lib/services/hr-queries";

export const metadata = { title: "Employees" };

const statusTone = (s: string) => (s === "active" ? "positive" : "neutral");

export default async function EmployeesPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("hr.view");
  const params = await readParams(searchParams);
  const pay = can(user.role, "payroll.view");
  const [rows, o] = await Promise.all([listEmployees({ q: params.q, status: params.status }), hrOverview()]);

  return (
    <>
      <div className="mb-6 grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <TileStat value={o.active} label="Active employees" sub={pay ? `${formatMYR(o.basic)} basic a month` : "Headcount"} icon={Users} />
        <TileStat value={o.onLeave} label="On leave today" sub="Approved leave covering today" icon={CalendarCheck} href="/hr/leave?status=approved" />
        <TileStat value={o.pendingLeave} label="Leave to approve" sub="Requests awaiting a decision" icon={Inbox} href="/hr/leave?status=pending" />
        <TileStat value={o.pendingClaims} label="Claims to approve" sub="Submitted expense claims" icon={Receipt} href="/hr/claims?status=submitted" />
      </div>
      {o.missingDob > 0 && (
        <div className="mb-5">
          <Notice tone="caution" title={`${o.missingDob} active employee${o.missingDob === 1 ? " has" : "s have"} no date of birth`}>
            Age-based EPF, SOCSO and EIS rules assume under 60 until a date of birth is recorded.
          </Notice>
        </div>
      )}
      <div className="mb-4 flex flex-wrap items-center gap-2">
        <SearchBox basePath="/hr" params={params} placeholder="Name, no., department, IC last 4" />
        <SelectFilter
          basePath="/hr"
          params={params}
          name="status"
          label="Active"
          options={[
            { value: "all", label: "All statuses" },
            { value: "resigned", label: "Resigned" },
            { value: "terminated", label: "Terminated" },
            { value: "retired", label: "Retired" },
          ]}
        />
        <div className="ml-auto">{can(user.role, "hr.manage") && <LinkButton href="/hr/employees/new" variant="primary">Add employee</LinkButton>}</div>
      </div>
      <Card>
        <CardBody className="p-0">
          {rows.length === 0 ? (
            <EmptyState
              title={params.q || params.status ? "No employees match" : "No employees yet"}
              description={params.q || params.status ? "Try another search or status." : "Add employees to start recording leave, claims and payroll."}
              action={can(user.role, "hr.manage") && !params.q ? <LinkButton href="/hr/employees/new" variant="primary">Add employee</LinkButton> : undefined}
            />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th>Department / position</th>
                  <th>Type</th>
                  <th>Hired</th>
                  <th>Status</th>
                  {pay && <th className="r">Basic salary</th>}
                  <th>Self-service login</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((e) => (
                  <tr key={e.id}>
                    <td>
                      <Link href={`/hr/employees/${e.id}`} className="font-semibold text-ink hover:underline">
                        {e.fullName}
                      </Link>
                      <div className="text-[11.5px] text-mist">
                        {e.employeeNo}
                        {e.residency !== "citizen" && ` · ${e.residency === "foreign" ? "Non-citizen" : "PR"}`}
                      </div>
                    </td>
                    <td>
                      {e.department ?? "—"}
                      <div className="text-[11.5px] text-mist">{e.position ?? ""}</div>
                    </td>
                    <td>{label(e.employmentType)}</td>
                    <td className="num">{formatDate(e.hireDate)}</td>
                    <td>
                      <Badge tone={statusTone(e.status)}>{label(e.status)}</Badge>
                      {e.terminationDate && <div className="text-[11.5px] text-mist">Last day {formatDate(e.terminationDate)}</div>}
                    </td>
                    {pay && <td className="r num">{formatMYR(e.basicSalary)}</td>}
                    <td className="text-[12.5px] text-mist">{e.userEmail ?? "Not linked"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </>
  );
}
