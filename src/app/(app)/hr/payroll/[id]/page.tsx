import { PREPARING_ACTIONS, preparedBy } from "@/lib/services/segregation";
import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { ArrowLeft, TriangleAlert } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { ExportLinks } from "@/components/export-links";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Stat, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDate, localDate } from "@/lib/dates";
import { formatMYR, formatNumber, fromSen, toSen } from "@/lib/money";
import { label } from "@/lib/status";
import { bankOptions, runItems } from "@/lib/services/hr-queries";
import { AGENCIES, agencyTotals, approvalBlockers, periodLabel, type Agency } from "@/lib/services/payroll/payroll";
import { SCHEDULES, type ScheduleType } from "@/lib/services/payroll/documents";

export const metadata = { title: "Payroll run" };

const runTone = (s: string) => (s === "paid" ? "positive" : s === "approved" ? "info" : s === "draft" ? "caution" : "neutral");
type Profile = { employeeNo?: string; fullName?: string; department?: string | null };

export default async function PayrollRunPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("payroll.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [run] = await db().select().from(schema.payrollRuns).where(eq(schema.payrollRuns.id, id)).limit(1);
  if (!run) notFound();
  const manage = can(user.role, "payroll.manage");
  const approver = can(user.role, "payroll.approve");
  // Whoever created the run or changed its lines does not approve it.
  const prepared = (await preparedBy(db(), "payroll_run", run.id, [...PREPARING_ACTIONS.payroll_run], [run.createdBy])).has(user.id);
  const [items, ruleSet, blockers, owed, banks, entries] = await Promise.all([
    runItems(id),
    run.ruleSetId ? db().select({ id: schema.statutoryRuleSets.id, name: schema.statutoryRuleSets.name, status: schema.statutoryRuleSets.status }).from(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, run.ruleSetId)).limit(1).then((r) => r[0]) : Promise.resolve(undefined),
    run.status === "draft" ? approvalBlockers(db(), run) : Promise.resolve([]),
    agencyTotals(db(), id),
    bankOptions(),
    db()
      .select({ id: schema.journalEntries.id, entryNo: schema.journalEntries.entryNo, date: schema.journalEntries.entryDate, description: schema.journalEntries.description, event: schema.journalEntries.sourceEvent })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "payroll_run"), eq(schema.journalEntries.sourceId, id)))
      .orderBy(asc(schema.journalEntries.createdAt)),
  ]);
  const sum = (k: "epfEmployee" | "epfEmployer" | "socsoEmployee" | "socsoEmployer" | "eisEmployee" | "eisEmployer" | "lindungEmployee" | "pcb" | "zakat" | "otherDeductions" | "reimbursements" | "hrdLevy") =>
    fromSen(items.reduce((a, it) => a + toSen(it[k]), 0));
  const warned = items.filter((it) => it.warnings.length > 0).length;
  const posted = run.status === "approved" || run.status === "paid";
  const agencies = (Object.keys(AGENCIES) as Agency[]).filter((a) => owed[a] > 0 || run.remittances[a]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href="/hr/payroll" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> Payroll runs
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            {periodLabel(run.periodYear, run.periodMonth)} <span className="num text-[15px] font-semibold text-mist">{run.runNo}</span>
            <Badge tone={runTone(run.status)}>{label(run.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-mist">
            Pay date {formatDate(run.payDate)}
            {ruleSet && (
              <>
                {" · Rules: "}
                <Link href={`/hr/setup/rule-sets/${ruleSet.id}`} className="hover:underline">
                  {ruleSet.name}
                </Link>{" "}
                {run.ruleSetVerified ? "(verified when calculated)" : "(unverified when calculated)"}
              </>
            )}
            {run.computedAt && ` · Calculated ${run.computedAt.toLocaleString("en-MY", { dateStyle: "medium", timeStyle: "short" })}`}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {run.status === "draft" && manage && (
            <>
              <ActionButton url={`/api/payroll/runs/${id}`} body={{ action: "regenerate" }} confirm="Rebuild every employee from current records, recurring items, unpaid leave and approved claims? Manual lines and MTD overrides are kept.">
                Rebuild
              </ActionButton>
              <ActionButton url={`/api/payroll/runs/${id}`} body={{ action: "recalculate" }}>
                Recalculate
              </ActionButton>
              <ActionButton url={`/api/payroll/runs/${id}`} method="DELETE" variant="ghost" confirm={`Delete draft ${run.runNo}?`}>
                Delete draft
              </ActionButton>
            </>
          )}
          {run.status === "draft" && approver && prepared && blockers.length === 0 && <span className="self-center text-[12.5px] text-mist">You prepared this run: another payroll approver approves it</span>}
          {run.status === "draft" && approver && !prepared && blockers.length === 0 && (
            <ActionButton url={`/api/payroll/runs/${id}`} body={{ action: "approve" }} variant="primary" confirm={`Approve ${run.runNo}? The accrual is posted to the ledger and the figures are frozen.`}>
              Approve & post
            </ActionButton>
          )}
          {run.status === "approved" && approver && (
            <ActionButton url={`/api/payroll/runs/${id}`} body={{ action: "void" }} variant="danger" prompt="Why is this run being voided? The ledger entry will be reversed." promptField="reason">
              Void run
            </ActionButton>
          )}
        </div>
      </div>

      {run.status === "void" && (
        <Notice tone="neutral" title="This run was voided">
          {run.voidReason ?? "No reason recorded."} Its ledger entry has been reversed and the month can be prepared again.
        </Notice>
      )}
      {run.status === "draft" && blockers.length > 0 && (
        <Notice tone="caution" title="Approval is blocked">
          <ul className="list-disc space-y-1 pl-5">
            {blockers.map((b) => (
              <li key={b}>{b}</li>
            ))}
          </ul>
        </Notice>
      )}
      {run.status === "draft" && blockers.length === 0 && (
        <Notice tone="info" title="Ready for approval">
          Approval re-runs the calculation and stops if anything has changed since the figures on this page were produced.
        </Notice>
      )}

      <Card>
        <CardBody className="grid gap-5 sm:grid-cols-2 lg:grid-cols-5">
          <Stat label="Employees" value={run.employeeCount} sub={warned ? `${warned} with warnings` : "No warnings"} />
          <Stat label="Gross pay" value={formatMYR(run.totalGross)} sub={Number(sum("reimbursements")) ? `+ ${formatMYR(sum("reimbursements"))} reimbursements` : undefined} />
          <Stat label="Net pay" value={formatMYR(run.totalNet)} sub="Paid to employees" />
          <Stat label="Employer contributions" value={formatMYR(fromSen(toSen(sum("epfEmployer")) + toSen(sum("socsoEmployer")) + toSen(sum("eisEmployer")) + toSen(sum("hrdLevy"))))} sub="EPF, SOCSO, EIS, HRD" />
          <Stat label="Employer cost" value={formatMYR(run.totalEmployerCost)} sub="Gross + employer contributions" />
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Employees" description={run.status === "draft" ? "Open an employee to add one-off pay items, enter an MTD figure from LHDN or see the working." : "Figures are frozen."} />
        <CardBody className="p-0">
          {items.length === 0 ? (
            <EmptyState title="No employees in this run" description="Only active employees with a hire date on or before the month end are included. Check employee records, then rebuild." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Employee</th>
                  <th className="r">Days</th>
                  <th className="r">Gross</th>
                  <th className="r">EPF</th>
                  <th className="r">SOCSO / EIS</th>
                  <th className="r">MTD</th>
                  <th className="r">Other ded.</th>
                  <th className="r">Net pay</th>
                  <th className="r">Employer cost</th>
                </tr>
              </thead>
              <tbody>
                {items.map((it) => {
                  const p = it.profile as Profile;
                  return (
                    <tr key={it.id}>
                      <td>
                        <Link href={`/hr/payroll/${id}/items/${it.id}`} className="font-semibold hover:underline">
                          {p.fullName}
                        </Link>
                        <div className="text-[11.5px] text-mist">
                          {p.employeeNo}
                          {p.department ? ` · ${p.department}` : ""}
                        </div>
                        {it.warnings.length > 0 && (
                          <div className="mt-0.5 inline-flex items-center gap-1 text-[11.5px] text-caution">
                            <TriangleAlert size={12} aria-hidden /> {it.warnings.length} warning{it.warnings.length === 1 ? "" : "s"}
                          </div>
                        )}
                      </td>
                      <td className="r num">
                        {it.daysPaid}/{it.daysInMonth}
                        {Number(it.unpaidLeaveDays) > 0 && <div className="text-[11.5px] text-negative">−{formatNumber(it.unpaidLeaveDays)} unpaid</div>}
                      </td>
                      <td className="r num">{formatMYR(it.grossPay)}</td>
                      <td className="r num">
                        {formatMYR(it.epfEmployee)}
                        <div className="text-[11.5px] text-mist">ER {formatMYR(it.epfEmployer)}</div>
                      </td>
                      <td className="r num">
                        {formatMYR(fromSen(toSen(it.socsoEmployee) + toSen(it.lindungEmployee) + toSen(it.eisEmployee)))}
                        <div className="text-[11.5px] text-mist">ER {formatMYR(fromSen(toSen(it.socsoEmployer) + toSen(it.eisEmployer)))}</div>
                      </td>
                      <td className="r num">
                        {formatMYR(it.pcb)}
                        {it.pcbOverride !== null && <div className="text-[11.5px] text-mist">LHDN figure</div>}
                      </td>
                      <td className="r num">{formatMYR(fromSen(toSen(it.otherDeductions) + toSen(it.zakat)))}</td>
                      <td className="r num font-semibold">{formatMYR(it.netPay)}</td>
                      <td className="r num">{formatMYR(it.employerCost)}</td>
                    </tr>
                  );
                })}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-5 lg:grid-cols-2">
        <Card>
          <CardHeader title="Statutory payments" description={posted ? "Record each payment to the agency once made. Each posts against the payable the approval created." : "Amounts owed once the run is approved."} />
          <CardBody className="p-0">
            {agencies.length === 0 ? (
              <p className="p-5 text-[13px] text-mist">Nothing owed to agencies for this run.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Agency</th>
                    <th className="r">Amount</th>
                    <th>Status</th>
                  </tr>
                </thead>
                <tbody>
                  {agencies.map((a) => {
                    const done = run.remittances[a];
                    return (
                      <tr key={a}>
                        <td>{AGENCIES[a].label}</td>
                        <td className="r num">{formatMYR(done ? done.amount : fromSen(owed[a]))}</td>
                        <td>
                          {done ? (
                            <span className="text-[12.5px]">
                              <Badge tone="positive">Paid</Badge> {formatDate(done.date)}
                              {done.reference && <span className="text-mist"> · ref {done.reference}</span>}
                            </span>
                          ) : posted && approver ? (
                            <details>
                              <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Record payment</summary>
                              <div className="mt-3 min-w-[260px]">
                                <EntityForm
                                  url={`/api/payroll/runs/${id}`}
                                  extra={{ action: "remit", agency: a }}
                                  submitLabel="Record"
                                  columns={1}
                                  initial={{ date: localDate(), bankAccountId: banks[0]?.value }}
                                  fields={[
                                    { name: "date", label: "Paid on", type: "date", required: true },
                                    { name: "bankAccountId", label: "From", type: "select", required: true, options: banks },
                                    { name: "reference", label: "Agency reference / receipt no." },
                                  ]}
                                />
                              </div>
                            </details>
                          ) : (
                            <Badge tone={posted ? "caution" : "neutral"}>{posted ? "Owed" : "Not yet due"}</Badge>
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

        <div className="space-y-5">
          {run.status === "approved" && approver && (
            <Card>
              <CardHeader title="Record salary payment" description={`Net pay of ${formatMYR(run.totalNet)} paid to employees. Approved claims included in this run are marked paid.`} />
              <CardBody>
                {banks.length === 0 ? (
                  <p className="text-[13px] text-mist">Add a bank account in Settings first.</p>
                ) : (
                  <EntityForm
                    url={`/api/payroll/runs/${id}`}
                    extra={{ action: "pay" }}
                    submitLabel="Record payment"
                    initial={{ date: run.payDate, bankAccountId: banks[0]?.value }}
                    fields={[
                      { name: "date", label: "Paid on", type: "date", required: true },
                      { name: "bankAccountId", label: "From", type: "select", required: true, options: banks },
                    ]}
                  />
                )}
              </CardBody>
            </Card>
          )}
          <Card>
            <CardHeader title="Schedules" description={can(user.role, "hr.pii") ? "Working papers for checking and keying into agency portals; they are not portal upload files. Downloads are audited." : "Identifiers are masked for your role. Downloads are audited."} />
            <CardBody className="space-y-3">
              {(Object.keys(SCHEDULES) as ScheduleType[]).map((t) => (
                <div key={t} className="grid grid-cols-[1fr_auto] items-center gap-3">
                  <span className="min-w-0 text-[13px] font-medium text-ink">{SCHEDULES[t].label}</span>
                  <ExportLinks href={`/api/payroll/runs/${id}/export?type=${t}`} label="Download" />
                </div>
              ))}
            </CardBody>
          </Card>
          {entries.length > 0 && (
            <Card>
              <CardHeader title="Ledger entries" />
              <CardBody className="p-0">
                <Table>
                  <tbody>
                    {entries.map((e) => (
                      <tr key={e.id}>
                        <td className="num">{e.entryNo}</td>
                        <td className="num">{formatDate(e.date)}</td>
                        <td className="text-[12.5px]">{e.description}</td>
                        <td>{e.event.endsWith(":reversal") ? <Badge>Reversal</Badge> : <Badge tone="positive">{e.event === "accrual" ? "Accrual" : e.event === "payment" ? "Salaries" : "Remittance"}</Badge>}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </CardBody>
            </Card>
          )}
        </div>
      </div>
      {run.notes && <p className="text-[12.5px] text-mist">Notes: {run.notes}</p>}
    </div>
  );
}
