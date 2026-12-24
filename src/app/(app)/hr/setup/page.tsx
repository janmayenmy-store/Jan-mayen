import Link from "next/link";
import { redirect } from "next/navigation";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm, type FieldDef } from "@/components/forms/entity-form";
import { SectionedForm } from "@/components/forms/sectioned-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatNumber } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { holidays, payItemTypes, ruleSets } from "@/lib/services/hr-queries";
import { db, schema } from "@/lib/db";
import { asc } from "drizzle-orm";

export const metadata = { title: "HR & payroll setup" };

const DAY_NAMES = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

const payItemFields: FieldDef[] = [
  { name: "code", label: "Code", required: true, placeholder: "e.g. MEAL" },
  { name: "name", label: "Name", required: true },
  {
    name: "kind",
    label: "Kind",
    type: "select",
    required: true,
    options: [
      { value: "earning", label: "Earning — adds to gross pay" },
      { value: "deduction", label: "Deduction — taken from net pay" },
      { value: "relief", label: "Relief — TP1 claim for MTD only" },
    ],
  },
  {
    name: "pcb",
    label: "Tax treatment",
    type: "select",
    required: true,
    options: [
      { value: "normal", label: "Normal remuneration" },
      { value: "additional", label: "Additional (bonus, arrears, irregular)" },
      { value: "exempt", label: "Not taxable / reimbursement" },
    ],
  },
  { name: "accountCode", label: "Ledger account", required: true, hint: "Expense for earnings; receivable or payable for deductions; '-' for reliefs" },
  { name: "note", label: "Note" },
  { name: "epf", label: "Subject to EPF", type: "checkbox" },
  { name: "socso", label: "Subject to SOCSO", type: "checkbox" },
  { name: "eis", label: "Subject to EIS", type: "checkbox" },
  { name: "hrd", label: "Subject to HRD levy", type: "checkbox" },
  { name: "isActive", label: "Active", type: "checkbox" },
];

const leaveTypeFields: FieldDef[] = [
  { name: "code", label: "Code", required: true },
  { name: "name", label: "Name", required: true },
  { name: "entitlement", label: "Entitlement by years of service", placeholder: "0:8, 2:12, 5:16", hint: "Completed years : days a year. Blank = no fixed balance (e.g. unpaid leave)", span: 2 },
  { name: "carryForwardMax", label: "Carry forward up to (days)", type: "number", min: 0, step: "0.5" },
  { name: "gender", label: "Only for", type: "select", options: [{ value: "female", label: "Female employees" }, { value: "male", label: "Male employees" }] },
  { name: "sortOrder", label: "Sort order", type: "number", min: 0 },
  { name: "note", label: "Note" },
  { name: "paid", label: "Paid leave", type: "checkbox" },
  { name: "prorate", label: "Prorate by completed months in the year of joining or leaving", type: "checkbox" },
  { name: "calendarDays", label: "Count calendar days (not working days)", type: "checkbox" },
  { name: "isActive", label: "Active", type: "checkbox" },
];

export default async function HrSetupPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser();
  const payrollView = can(user.role, "payroll.view");
  const hrView = can(user.role, "hr.view");
  if (!payrollView && !can(user.role, "hr.manage")) redirect("/forbidden?need=payroll.view");
  const params = await readParams(searchParams);
  const year = Number(params.year) || Number(localDate().slice(0, 4));
  const payrollManage = can(user.role, "payroll.manage");
  const payrollApprove = can(user.role, "payroll.approve");
  const hrManage = can(user.role, "hr.manage");
  const [hr, sets, items, leaveTypes, hols] = await Promise.all([
    getSettings("hr"),
    payrollView ? ruleSets() : Promise.resolve([]),
    payrollView ? payItemTypes() : Promise.resolve([]),
    hrView || hrManage ? db().select().from(schema.leaveTypes).orderBy(asc(schema.leaveTypes.sortOrder), asc(schema.leaveTypes.name)) : Promise.resolve([]),
    holidays(year),
  ]);
  const latest = sets[0];

  return (
    <div className="space-y-6">
      {payrollView && (
        <Card>
          <CardHeader
            title="Payroll settings"
            description={payrollApprove ? "Employer registration numbers appear on payslips and schedules." : "Only a payroll approver can change these settings."}
          />
          <CardBody>
            <SectionedForm
              url="/api/hr/settings"
              method="PUT"
              readOnly={!payrollApprove}
              initial={hr}
              sections={[
                {
                  title: "Working time",
                  description: `Leave is counted on ${hr.workDays.map((d) => DAY_NAMES[d]).join(", ") || "no days"}, excluding public holidays.`,
                  fields: [
                    { name: "workDays", label: "Working days", type: "tags", hint: "0 = Sunday … 6 = Saturday; 1, 2, 3, 4, 5 is Monday to Friday" },
                    { name: "unpaidLeaveDivisor", label: "Unpaid leave divisor", type: "number", min: 1, step: "0.5", hint: "Daily rate = monthly basic ÷ this (26 under the Employment Act)" },
                    { name: "payDay", label: "Pay day", type: "number", min: 0, max: 31, hint: "Day of the month; 0 = last day" },
                  ],
                },
                {
                  title: "Employer numbers",
                  fields: [
                    { name: "epfEmployerNo", label: "EPF employer no." },
                    { name: "socsoEmployerNo", label: "SOCSO employer code" },
                    { name: "lhdnEmployerNo", label: "LHDN employer no. (E)" },
                    { name: "hrdCorpNo", label: "HRD Corp registration no." },
                  ],
                },
                {
                  title: "HRD Corp & claims",
                  description: "The levy applies only once you are registered with HRD Corp.",
                  fields: [
                    { name: "hrdRegistered", label: "Registered with HRD Corp", type: "checkbox" },
                    { name: "hrdRate", label: "Levy rate (%)", type: "number", min: 0, max: 5, step: "0.1", hint: "1% for 10 or more Malaysian employees; 0.5% optional for 5–9" },
                    { name: "claimsViaPayroll", label: "Reimburse approved claims through payroll", type: "checkbox" },
                  ],
                },
                { title: "Payslip", fields: [{ name: "payslipNote", label: "Note printed on payslips", type: "textarea", span: 2 }] },
              ]}
            />
          </CardBody>
        </Card>
      )}

      {payrollView && (
        <Card>
          <CardHeader
            title="Statutory rule sets"
            description="EPF rates, SOCSO, EIS and LINDUNG tables and MTD tax brackets, effective from a date. A rule set must be verified against the official publications before payroll can be approved."
          />
          <CardBody className="p-0">
            {sets.length === 0 ? (
              <EmptyState title="No rule sets" description="Run the database seed to load the draft rule set, then verify it." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Name</th>
                    <th>Effective from</th>
                    <th>Status</th>
                    <th>Verified</th>
                  </tr>
                </thead>
                <tbody>
                  {sets.map((s) => (
                    <tr key={s.id}>
                      <td>
                        <Link href={`/hr/setup/rule-sets/${s.id}`} className="font-semibold hover:underline">
                          {s.name}
                        </Link>
                      </td>
                      <td className="num">{formatDate(s.effectiveFrom)}</td>
                      <td>
                        <Badge tone={s.status === "verified" ? "positive" : "caution"}>{label(s.status)}</Badge>
                      </td>
                      <td className="text-[12.5px] text-graphite">{s.verifiedAt ? `${formatDate(s.verifiedAt.toISOString().slice(0, 10))}${s.verificationNote ? ` — ${s.verificationNote}` : ""}` : "—"}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
          {payrollManage && latest && (
            <CardBody className="border-t border-line">
              <details>
                <summary className="cursor-pointer text-[13px] font-semibold text-ink">New rule set from &ldquo;{latest.name}&rdquo;</summary>
                <p className="mb-4 mt-2 text-[12.5px] text-mist">Use this when rates change from a new date. It starts as a copy and as a draft; edit and verify it before the effective month is approved.</p>
                <EntityForm
                  url="/api/hr/rule-sets"
                  submitLabel="Create draft"
                  redirectTemplate="/hr/setup/rule-sets/{id}"
                  extra={{ rules: latest.rules, sources: latest.sources }}
                  fields={[
                    { name: "name", label: "Name", required: true, placeholder: "Malaysia statutory rates from …" },
                    { name: "effectiveFrom", label: "Effective from", type: "date", required: true },
                  ]}
                />
              </details>
            </CardBody>
          )}
        </Card>
      )}

      {payrollView && (
        <Card>
          <CardHeader title="Pay items" description="Earnings, deductions and reliefs used on employee records and in payroll runs. Statutory treatment follows each item's flags." />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Kind</th>
                  <th>Contributions</th>
                  <th>Tax</th>
                  <th>Account</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {items.map((t) => (
                  <tr key={t.id} className={t.isActive ? "" : "opacity-60"}>
                    <td>
                      <span className="font-semibold">{t.name}</span>
                      <div className="text-[11.5px] text-mist">
                        {t.code}
                        {t.isSystem ? " · system" : ""}
                        {t.isActive ? "" : " · inactive"}
                      </div>
                    </td>
                    <td>{label(t.kind)}</td>
                    <td className="text-[12.5px]">{t.kind === "earning" ? [t.epf && "EPF", t.socso && "SOCSO", t.eis && "EIS", t.hrd && "HRD"].filter(Boolean).join(", ") || "None" : "—"}</td>
                    <td className="text-[12.5px]">{t.kind === "earning" ? label(t.pcb) : "—"}</td>
                    <td className="num">{t.accountCode}</td>
                    <td className="r">
                      {payrollManage && !["BASIC", "UNPAID"].includes(t.code) && (
                        <details className="text-left">
                          <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Edit</summary>
                          <div className="mt-3 min-w-[420px]">
                            <EntityForm url={`/api/hr/pay-item-types/${t.id}`} method="PATCH" fields={payItemFields} initial={t} />
                          </div>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
          {payrollManage && (
            <CardBody className="border-t border-line">
              <details>
                <summary className="cursor-pointer text-[13px] font-semibold text-ink">Add a pay item</summary>
                <div className="mt-4">
                  <EntityForm url="/api/hr/pay-item-types" submitLabel="Add pay item" fields={payItemFields} initial={{ kind: "earning", pcb: "normal", epf: true, socso: true, eis: true, hrd: true, isActive: true, accountCode: "6010" }} />
                </div>
              </details>
            </CardBody>
          )}
        </Card>
      )}

      {(hrView || hrManage) && (
        <Card>
          <CardHeader title="Leave types" description="Entitlements are set by completed years of service at the end of the leave year. Check them against your employment contracts and the Employment Act." />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Leave type</th>
                  <th>Entitlement</th>
                  <th className="r">Carry forward</th>
                  <th>Rules</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {leaveTypes.map((t) => (
                  <tr key={t.id} className={t.isActive ? "" : "opacity-60"}>
                    <td>
                      <span className="font-semibold">{t.name}</span>
                      <div className="text-[11.5px] text-mist">
                        {t.code}
                        {t.paid ? " · paid" : " · unpaid"}
                      </div>
                    </td>
                    <td className="text-[12.5px]">{t.entitlement?.length ? t.entitlement.map((b) => `${b.days} days from ${b.minYears} yr`).join("; ") : "No fixed balance"}</td>
                    <td className="r num">{formatNumber(t.carryForwardMax)}</td>
                    <td className="text-[12.5px] text-graphite">{[t.prorate && "Prorated", t.calendarDays ? "Calendar days" : "Working days", t.gender && `${label(t.gender)} only`].filter(Boolean).join(" · ")}</td>
                    <td className="r">
                      {hrManage && (
                        <details className="text-left">
                          <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Edit</summary>
                          <div className="mt-3 min-w-[420px]">
                            <EntityForm
                              url={`/api/hr/leave-types/${t.id}`}
                              method="PATCH"
                              fields={leaveTypeFields}
                              initial={{ ...t, entitlement: t.entitlement?.map((b) => `${b.minYears}:${b.days}`).join(", ") ?? "", gender: t.gender ?? "" }}
                            />
                          </div>
                        </details>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </CardBody>
          {hrManage && (
            <CardBody className="border-t border-line">
              <details>
                <summary className="cursor-pointer text-[13px] font-semibold text-ink">Add a leave type</summary>
                <div className="mt-4">
                  <EntityForm url="/api/hr/leave-types" submitLabel="Add leave type" fields={leaveTypeFields} initial={{ paid: true, isActive: true, carryForwardMax: 0, sortOrder: 50 }} />
                </div>
              </details>
            </CardBody>
          )}
        </Card>
      )}

      <Card id="holidays">
        <CardHeader
          title={`Public holidays ${year}`}
          description="Holidays your business observes. They are excluded when counting leave days. Add the national and state holidays that apply to you."
          actions={
            <span className="flex gap-2 text-[12.5px] font-semibold">
              <Link href={`/hr/setup?year=${year - 1}#holidays`} className="text-mist hover:text-ink">
                ← {year - 1}
              </Link>
              <Link href={`/hr/setup?year=${year + 1}#holidays`} className="text-mist hover:text-ink">
                {year + 1} →
              </Link>
            </span>
          }
        />
        <CardBody className="grid gap-6 lg:grid-cols-2">
          <div>
            {hols.length === 0 ? (
              <p className="text-[13px] text-mist">None recorded for {year}.</p>
            ) : (
              <ul className="divide-y divide-line">
                {hols.map((h) => (
                  <li key={h.id} className="flex items-center justify-between gap-3 py-2 text-[13px]">
                    <span>
                      <span className="num mr-3 text-graphite">{formatDate(h.holidayDate)}</span>
                      {h.name}
                    </span>
                    {hrManage && (
                      <ActionButton url={`/api/hr/holidays?id=${h.id}`} method="DELETE" size="sm" variant="ghost" confirm={`Remove ${h.name}?`}>
                        Remove
                      </ActionButton>
                    )}
                  </li>
                ))}
              </ul>
            )}
          </div>
          {hrManage && (
            <EntityForm
              url="/api/hr/holidays"
              submitLabel="Add holidays"
              columns={1}
              fields={[{ name: "text", label: "Holidays, one per line", type: "textarea", required: true, placeholder: `${year}-08-31, National Day\n${year}-09-16, Malaysia Day`, hint: "YYYY-MM-DD, name. Existing dates are updated." }]}
            />
          )}
        </CardBody>
      </Card>
    </div>
  );
}
