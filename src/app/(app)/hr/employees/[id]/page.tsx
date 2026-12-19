import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeft, Download } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, EmptyState, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { label } from "@/lib/status";
import { leaveBalances } from "@/lib/services/hr";
import { employeePayslips, leaveAdjustments, listLeave, payItemTypes, payrollYears, recurringItems } from "@/lib/services/hr-queries";
import { periodLabel } from "@/lib/services/payroll/payroll";
import { ageOn } from "@/lib/services/payroll/statutory";
import { RevealPii } from "../../reveal-pii";

export const metadata = { title: "Employee" };

const leaveTone = (s: string) => (s === "approved" ? "positive" : s === "pending" ? "caution" : s === "rejected" ? "negative" : "neutral");

export default async function EmployeePage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: SearchParams }) {
  const user = await requireUser("hr.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const sp = await readParams(searchParams);
  const year = Number(sp.year) || Number(localDate().slice(0, 4));
  const [e] = await db().select().from(schema.employees).where(eq(schema.employees.id, id)).limit(1);
  if (!e) notFound();
  const pay = can(user.role, "payroll.view");
  const managePay = can(user.role, "payroll.manage");
  const manage = can(user.role, "hr.manage");
  const [balances, requests, adjustments, recurring, types, slips, years, login] = await Promise.all([
    leaveBalances(id, year),
    listLeave({ employeeId: id, limit: 20 }),
    leaveAdjustments(id, year),
    pay ? recurringItems(id) : Promise.resolve([]),
    managePay ? payItemTypes() : Promise.resolve([]),
    pay ? employeePayslips(id, { includeDraft: true }) : Promise.resolve([]),
    pay ? payrollYears(id) : Promise.resolve([]),
    e.userId ? db().select({ email: schema.users.email }).from(schema.users).where(eq(schema.users.id, e.userId)).limit(1) : Promise.resolve([]),
  ]);
  const age = e.dateOfBirth ? ageOn(e.dateOfBirth, localDate()) : null;

  return (
    <>
      <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
        <div>
          <Link href="/hr" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Employees
          </Link>
          <h2 className="text-[24px] font-bold tracking-[-0.02em] text-ink">{e.fullName}</h2>
          <div className="mt-1 flex flex-wrap items-center gap-2 text-[13px] text-mist">
            <span className="num">{e.employeeNo}</span>
            <Badge tone={e.status === "active" ? "positive" : "neutral"}>{label(e.status)}</Badge>
            {e.position && <span>{e.position}</span>}
            {e.department && <span>· {e.department}</span>}
          </div>
        </div>
        {manage && managePay && <LinkButton href={`/hr/employees/${id}/edit`} variant="primary">Edit employee</LinkButton>}
      </div>
      {!e.dateOfBirth && (
        <div className="mb-5">
          <Notice tone="caution">No date of birth recorded: age-based EPF, SOCSO and EIS rules will assume the employee is under 60.</Notice>
        </div>
      )}

      <div className="grid gap-5 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Employment" />
          <CardBody>
            <DefinitionList
              items={[
                { label: "Hire date", value: formatDate(e.hireDate) },
                { label: "Confirmation", value: formatDate(e.confirmationDate) },
                { label: "Employment type", value: label(e.employmentType) },
                { label: "Residency", value: e.residency === "citizen" ? "Malaysian citizen" : e.residency === "foreign" ? "Non-citizen" : "Permanent resident" },
                { label: "Date of birth", value: e.dateOfBirth ? `${formatDate(e.dateOfBirth)} (age ${age})` : "—" },
                { label: "Gender", value: label(e.gender) },
                { label: "Work email", value: e.workEmail ?? "—" },
                { label: "Phone", value: e.phone ?? "—" },
                { label: "Self-service login", value: login[0]?.email ?? "Not linked" },
                ...(e.terminationDate ? [{ label: "Last day", value: `${formatDate(e.terminationDate)}${e.terminationReason ? ` — ${e.terminationReason}` : ""}` }] : []),
                ...(e.notes ? [{ label: "Notes", value: e.notes }] : []),
              ]}
            />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Identifiers & bank" description="Encrypted; viewing is logged." />
          <CardBody>{can(user.role, "hr.pii") ? <RevealPii employeeId={id} last4={e.identityLast4} /> : <p className="text-[13px] text-mist">You do not have permission to view these details.</p>}</CardBody>
        </Card>

        {pay && (
          <Card className="xl:col-span-2">
            <CardHeader title="Pay & statutory" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Basic salary", value: `${formatMYR(e.basicSalary)} a month` },
                  { label: "Payment method", value: label(e.paymentMethod) },
                  { label: "EPF", value: e.epfEnabled ? `Yes${e.epfEmployeeRate ? ` · employee ${e.epfEmployeeRate}%` : ""}${e.epfEmployerRate ? ` · employer ${e.epfEmployerRate}%` : ""}` : "No" },
                  { label: "SOCSO", value: e.socsoEnabled ? (e.socsoCategory === "auto" ? "Yes (category by age)" : `Yes (${e.socsoCategory} category)`) : "No" },
                  { label: "EIS", value: e.eisEnabled ? "Yes" : "No" },
                  { label: "LINDUNG 24 Jam", value: e.lindungEnabled ? "Yes" : "No" },
                  { label: "HRD levy", value: e.hrdEnabled ? "Yes (if registered)" : "No" },
                  { label: "PCB / MTD", value: e.pcbEnabled ? `${e.taxResident ? `Category ${e.pcbCategory}` : "Non-resident"}${e.childReliefUnits ? ` · ${e.childReliefUnits} child unit(s)` : ""}${e.disabled ? " · OKU" : ""}` : "Not deducted" },
                  { label: "Zakat", value: Number(e.zakatMonthly) ? `${formatMYR(e.zakatMonthly)} a month` : "—" },
                  ...(e.tp3Year ? [{ label: `TP3 (${e.tp3Year})`, value: `Gross ${formatMYR(e.tp3Gross)} · EPF ${formatMYR(e.tp3Epf)} · MTD ${formatMYR(e.tp3Pcb)}` }] : []),
                ]}
              />
            </CardBody>
          </Card>
        )}
        {manage && (
          <Card>
            <CardHeader title={e.status === "active" ? "End employment" : "Employment status"} description={e.status === "active" ? "Record a resignation, termination or retirement. The last month is pro-rated in payroll." : "Reinstate if the record was ended by mistake."} />
            <CardBody>
              {e.status === "active" ? (
                <EntityForm
                  url={`/api/hr/employees/${id}`}
                  columns={1}
                  submitLabel="Record end of employment"
                  fields={[
                    { name: "status", label: "Reason", type: "select", required: true, options: [{ value: "resigned", label: "Resigned" }, { value: "terminated", label: "Terminated" }, { value: "retired", label: "Retired" }] },
                    { name: "terminationDate", label: "Last day of employment", type: "date", required: true },
                    { name: "reason", label: "Notes", type: "textarea" },
                  ]}
                />
              ) : (
                <ActionButton url={`/api/hr/employees/${id}`} body={{ status: "active" }} confirm="Reinstate this employee as active?">
                  Reinstate
                </ActionButton>
              )}
            </CardBody>
          </Card>
        )}

        {pay && (
          <Card className="xl:col-span-3">
            <CardHeader title="Recurring pay items" description="Added to every payroll run while active; earnings are pro-rated in part months." />
            <CardBody className="space-y-5">
              {recurring.length === 0 ? (
                <p className="text-[13px] text-mist">No recurring allowances or deductions.</p>
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Item</th>
                      <th>Description</th>
                      <th>From</th>
                      <th>To</th>
                      <th className="r">Amount / month</th>
                      {managePay && <th />}
                    </tr>
                  </thead>
                  <tbody>
                    {recurring.map((r) => (
                      <tr key={r.id}>
                        <td>
                          {r.name}
                          <div className="text-[11.5px] text-mist">{label(r.kind)}</div>
                        </td>
                        <td>{r.description ?? "—"}</td>
                        <td className="num">{formatDate(r.startDate)}</td>
                        <td className="num">{formatDate(r.endDate)}</td>
                        <td className="r num">{formatMYR(r.amount)}</td>
                        {managePay && (
                          <td className="r">
                            <ActionButton url={`/api/hr/employees/${id}/recurring?itemId=${r.id}`} method="DELETE" size="sm" variant="ghost" confirm="Remove this recurring item? Past payroll is not affected.">
                              Remove
                            </ActionButton>
                          </td>
                        )}
                      </tr>
                    ))}
                  </tbody>
                </Table>
              )}
              {managePay && (
                <details className="rounded-[18px] bg-white p-4">
                  <summary className="cursor-pointer text-[13px] font-semibold text-ink">Add a recurring item</summary>
                  <div className="mt-4">
                    <EntityForm
                      url={`/api/hr/employees/${id}/recurring`}
                      submitLabel="Add item"
                      fields={[
                        {
                          name: "itemTypeId",
                          label: "Pay item",
                          type: "select",
                          required: true,
                          options: types.filter((t) => t.isActive && t.kind !== "relief" && !["BASIC", "UNPAID", "REIMBURSE"].includes(t.code)).map((t) => ({ value: t.id, label: `${t.name} (${t.kind})` })),
                        },
                        { name: "amount", label: "Amount (RM / month)", type: "money", required: true, min: 0 },
                        { name: "description", label: "Description on payslip" },
                        { name: "startDate", label: "From (optional)", type: "date" },
                        { name: "endDate", label: "Until (optional)", type: "date" },
                      ]}
                    />
                  </div>
                </details>
              )}
            </CardBody>
          </Card>
        )}

        <Card className="xl:col-span-2">
          <CardHeader
            title={`Leave balances ${year}`}
            description="Entitlement + adjustments − approved − pending."
            actions={
              <div className="flex gap-1.5">
                <LinkButton size="sm" href={`/hr/employees/${id}?year=${year - 1}`}>
                  {year - 1}
                </LinkButton>
                <LinkButton size="sm" href={`/hr/employees/${id}?year=${year + 1}`}>
                  {year + 1}
                </LinkButton>
              </div>
            }
          />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Leave type</th>
                  <th className="r">Entitled</th>
                  <th className="r">Adjustments</th>
                  <th className="r">Approved</th>
                  <th className="r">Pending</th>
                  <th className="r">Available</th>
                </tr>
              </thead>
              <tbody>
                {balances.map((b) => (
                  <tr key={b.typeId}>
                    <td>
                      {b.name}
                      {!b.paid && <div className="text-[11.5px] text-mist">Unpaid</div>}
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
            {adjustments.length > 0 && (
              <div className="px-6 pb-5 text-[12.5px] text-mist">
                Adjustments: {adjustments.map((a) => `${a.type} ${Number(a.days) > 0 ? "+" : ""}${a.days} (${a.reason})`).join("; ")}
              </div>
            )}
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Recent leave" actions={<LinkButton size="sm" href={`/hr/leave?employee=${id}`}>All</LinkButton>} />
          <CardBody className="space-y-3">
            {requests.length === 0 ? (
              <p className="text-[13px] text-mist">No leave recorded.</p>
            ) : (
              requests.slice(0, 8).map((r) => (
                <div key={r.id} className="flex items-start justify-between gap-3 text-[13px]">
                  <div>
                    <div className="font-medium text-ink">{r.type}</div>
                    <div className="text-[12px] text-mist">
                      {formatDate(r.startDate)}
                      {r.endDate !== r.startDate && ` – ${formatDate(r.endDate)}`} · {formatNumber(r.days)} day(s)
                    </div>
                  </div>
                  <Badge tone={leaveTone(r.status)}>{label(r.status)}</Badge>
                </div>
              ))
            )}
          </CardBody>
        </Card>

        {pay && (
          <Card className="xl:col-span-3">
            <CardHeader
              title="Payslips"
              actions={
                years.length > 0 && (
                  <div className="flex flex-wrap gap-1.5">
                    {years.map((y) => (
                      <a key={y} href={`/api/payroll/year-end?type=ea&year=${y}&employeeId=${id}&format=pdf`} className="inline-flex h-8 items-center gap-1.5 rounded-full border border-line bg-white px-3.5 text-[12px] font-semibold text-ink hover:bg-fog">
                        <Download size={13} aria-hidden /> EA data {y}
                      </a>
                    ))}
                  </div>
                )
              }
            />
            <CardBody className="p-0">
              {slips.length === 0 ? (
                <EmptyState title="No payslips yet" description="Payslips appear here once the employee is included in a payroll run." />
              ) : (
                <Table>
                  <thead>
                    <tr>
                      <th>Month</th>
                      <th>Run</th>
                      <th>Status</th>
                      <th className="r">Gross</th>
                      <th className="r">PCB</th>
                      <th className="r">Net pay</th>
                      <th />
                    </tr>
                  </thead>
                  <tbody>
                    {slips.map((s) => (
                      <tr key={s.itemId}>
                        <td>{periodLabel(s.year, s.month)}</td>
                        <td>
                          <Link href={`/hr/payroll/${s.runId}/items/${s.itemId}`} className="hover:underline">
                            {s.runNo}
                          </Link>
                        </td>
                        <td>
                          <Badge tone={s.status === "paid" ? "positive" : s.status === "approved" ? "info" : "caution"}>{label(s.status)}</Badge>
                        </td>
                        <td className="r num">{formatMYR(s.gross)}</td>
                        <td className="r num">{formatMYR(s.pcb)}</td>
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
        )}
      </div>
    </>
  );
}
