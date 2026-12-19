import Link from "next/link";
import { EntityForm } from "@/components/forms/entity-form";
import { ExportLinks } from "@/components/export-links";
import { Badge, buttonClass, Card, CardBody, CardHeader, EmptyState, Notice, Select, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { label } from "@/lib/status";
import { employeeOptions, listRuns, payrollYears, ruleSets } from "@/lib/services/hr-queries";
import { MONTHS, periodLabel } from "@/lib/services/payroll/payroll";

export const metadata = { title: "Payroll" };

const runTone = (s: string) => (s === "paid" ? "positive" : s === "approved" ? "info" : s === "draft" ? "caution" : "neutral");

export default async function PayrollPage() {
  const user = await requireUser("payroll.view");
  const manage = can(user.role, "payroll.manage");
  const [runs, sets, years, emps, hr] = await Promise.all([listRuns(), ruleSets(), payrollYears(), employeeOptions({ activeOnly: false }), getSettings("hr")]);
  const today = localDate();
  const [y, m] = [Number(today.slice(0, 4)), Number(today.slice(5, 7))];
  const effective = sets.filter((s) => s.effectiveFrom <= today).sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  const taken = new Set(runs.filter((r) => r.status !== "void").map((r) => `${r.periodYear}-${r.periodMonth}`));
  const suggested = taken.has(`${y}-${m}`) ? (m === 12 ? { y: y + 1, m: 1 } : { y, m: m + 1 }) : { y, m };
  const dim = new Date(Date.UTC(suggested.y, suggested.m, 0)).getUTCDate();
  const payDate = `${suggested.y}-${String(suggested.m).padStart(2, "0")}-${String(hr.payDay > 0 ? Math.min(hr.payDay, dim) : dim).padStart(2, "0")}`;

  return (
    <div className="space-y-6">
      {!effective ? (
        <Notice tone="negative" title="No statutory rule set is in effect">
          Payroll needs EPF, SOCSO, EIS and MTD rules effective for the month. Add one in{" "}
          <Link href="/hr/setup" className="font-semibold underline">
            Setup
          </Link>
          .
        </Notice>
      ) : effective.status !== "verified" ? (
        <Notice tone="caution" title={`Statutory rules not verified: ${effective.name}`}>
          Draft runs can be prepared and checked, but approval stays blocked until a payroll approver checks the rates and the SOCSO, EIS and LINDUNG tables against the official KWSP, PERKESO and LHDN publications and marks
          the rule set as verified.{" "}
          <Link href={`/hr/setup/rule-sets/${effective.id}`} className="font-semibold underline">
            Review the rule set
          </Link>
        </Notice>
      ) : null}

      <Card>
        <CardHeader title="Payroll runs" description="One run per month. A run moves from draft to approved (posted to the ledger) to paid." />
        <CardBody className="p-0">
          {runs.length === 0 ? (
            <EmptyState title="No payroll runs yet" description="Prepare the first month below. Employees need a basic salary and statutory details on their record." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Run</th>
                  <th>Period</th>
                  <th>Pay date</th>
                  <th className="r">Employees</th>
                  <th className="r">Gross</th>
                  <th className="r">Net pay</th>
                  <th className="r">Employer cost</th>
                  <th>Status</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td>
                      <Link href={`/hr/payroll/${r.id}`} className="num font-semibold hover:underline">
                        {r.runNo}
                      </Link>
                    </td>
                    <td>{periodLabel(r.periodYear, r.periodMonth)}</td>
                    <td className="num">{formatDate(r.payDate)}</td>
                    <td className="r num">{r.employeeCount}</td>
                    <td className="r num">{formatMYR(r.totalGross)}</td>
                    <td className="r num">{formatMYR(r.totalNet)}</td>
                    <td className="r num">{formatMYR(r.totalEmployerCost)}</td>
                    <td>
                      <Badge tone={runTone(r.status)}>{label(r.status)}</Badge>
                      {r.status === "draft" && !r.ruleSetVerified && <div className="text-[11.5px] text-mist">Rules unverified</div>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        {manage && (
          <Card>
            <CardHeader title="Prepare a payroll run" description="Builds a draft from active employees, recurring pay items, approved unpaid leave and approved claims. Nothing is posted until approval." />
            <CardBody>
              <EntityForm
                url="/api/payroll/runs"
                submitLabel="Prepare draft"
                redirectTemplate="/hr/payroll/{id}"
                initial={{ year: suggested.y, month: String(suggested.m), payDate }}
                fields={[
                  { name: "year", label: "Year", type: "number", required: true, min: 2020, max: 2100 },
                  { name: "month", label: "Month", type: "select", required: true, options: MONTHS.map((n, i) => ({ value: String(i + 1), label: n })) },
                  { name: "payDate", label: "Pay date", type: "date", required: true },
                  { name: "notes", label: "Notes", span: 2 },
                ]}
              />
            </CardBody>
          </Card>
        )}
        <Card>
          <CardHeader title="Year-end returns" description="Figures from approved and paid runs for Form E (CP8D) and each employee's EA statement. Check them against LHDN's current forms before filing." />
          <CardBody>
            {years.length === 0 ? (
              <p className="text-[13px] text-mist">Available once a payroll run has been approved.</p>
            ) : (
              <div className="space-y-5">
                {years.map((yr) => (
                  <div key={yr} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-3">
                      <span className="text-[14px] font-semibold text-ink">{yr}</span>
                      <ExportLinks href={`/api/payroll/year-end?year=${yr}&type=cp8d`} label="CP8D data" />
                    </div>
                    <form action="/api/payroll/year-end" method="get" className="flex flex-wrap items-center gap-2">
                      <input type="hidden" name="year" value={yr} />
                      <input type="hidden" name="type" value="ea" />
                      <Select name="employeeId" required defaultValue="" className="max-w-[260px]" aria-label="Employee">
                        <option value="" disabled>
                          Employee for EA…
                        </option>
                        {emps.map((e) => (
                          <option key={e.id} value={e.id}>
                            {e.label}
                          </option>
                        ))}
                      </Select>
                      <Select name="format" defaultValue="pdf" className="max-w-[110px]" aria-label="Format">
                        <option value="pdf">PDF</option>
                        <option value="xlsx">Excel</option>
                        <option value="csv">CSV</option>
                      </Select>
                      <button type="submit" className={buttonClass("secondary")}>
                        EA statement
                      </button>
                    </form>
                  </div>
                ))}
              </div>
            )}
          </CardBody>
        </Card>
      </div>
    </div>
  );
}
