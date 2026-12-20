import { PREPARING_ACTIONS, preparedBy } from "@/lib/services/segregation";
import Link from "next/link";
import { notFound } from "next/navigation";
import { eq } from "drizzle-orm";
import { ArrowLeft } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDate } from "@/lib/dates";
import { formatMYR, formatNumber } from "@/lib/money";
import { RULES_SCHEMA, type StatutoryRules } from "@/lib/services/payroll/statutory";

export const metadata = { title: "Statutory rule set" };

const pct = (v: number) => `${formatNumber(v)}%`;

function BandTable({ rows, cols }: { rows: Record<string, number>[]; cols: { key: string; label: string }[] }) {
  return (
    <details className="mt-3">
      <summary className="cursor-pointer text-[12.5px] font-semibold text-ink">Contribution table ({rows.length} bands)</summary>
      <div className="mt-2 max-h-[320px] overflow-auto rounded-[14px] bg-white">
        <Table>
          <thead>
            <tr>
              <th className="r">Wages up to</th>
              {cols.map((c) => (
                <th key={c.key} className="r">
                  {c.label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.upTo}>
                <td className="r num">{formatMYR(r.upTo)}</td>
                {cols.map((c) => (
                  <td key={c.key} className="r num">
                    {formatMYR(r[c.key])}
                  </td>
                ))}
              </tr>
            ))}
          </tbody>
        </Table>
      </div>
    </details>
  );
}

const origin = (o: "generated" | "imported") =>
  o === "imported" ? <Badge tone="positive">Imported table</Badge> : <Badge tone="caution">Generated table — import the official one</Badge>;

export default async function RuleSetPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("payroll.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const [rs] = await db().select().from(schema.statutoryRuleSets).where(eq(schema.statutoryRuleSets.id, id)).limit(1);
  if (!rs) notFound();
  const parsed = RULES_SCHEMA.safeParse(rs.rules);
  const r: StatutoryRules | null = parsed.success ? parsed.data : null;
  const [verifier, usedBy] = await Promise.all([
    rs.verifiedBy ? db().select({ name: schema.users.name }).from(schema.users).where(eq(schema.users.id, rs.verifiedBy)).limit(1).then((x) => x[0]?.name) : Promise.resolve(undefined),
    db().select({ id: schema.payrollRuns.id, runNo: schema.payrollRuns.runNo, status: schema.payrollRuns.status }).from(schema.payrollRuns).where(eq(schema.payrollRuns.ruleSetId, id)),
  ]);
  const manage = can(user.role, "payroll.manage");
  const approver = can(user.role, "payroll.approve");
  const prepared = (await preparedBy(db(), "statutory_rule_set", rs.id, [...PREPARING_ACTIONS.statutory_rule_set], [rs.createdBy])).has(user.id);
  const generated = r ? (["socso", "eis", "lindung"] as const).filter((k) => r[k].tableOrigin === "generated") : [];

  return (
    <div className="space-y-6">
      <div>
        <Link href="/hr/setup" className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
          <ArrowLeft size={14} aria-hidden /> Setup
        </Link>
        <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
          {rs.name}
          <Badge tone={rs.status === "verified" ? "positive" : "caution"}>{rs.status === "verified" ? "Verified" : "Draft — not verified"}</Badge>
        </h2>
        <p className="mt-1 text-[13px] text-mist">
          Effective from {formatDate(rs.effectiveFrom)}
          {usedBy.length > 0 && ` · used by ${usedBy.map((u) => u.runNo).join(", ")}`}
        </p>
      </div>

      {rs.status === "verified" ? (
        <Notice tone="positive" title={`Verified${verifier ? ` by ${verifier}` : ""}${rs.verifiedAt ? ` on ${formatDate(rs.verifiedAt.toISOString().slice(0, 10))}` : ""}`}>
          {rs.verificationNote}
          {generated.length > 0 && ` Note: the ${generated.map((g) => g.toUpperCase()).join(", ")} table(s) are still generated, not imported.`}
        </Notice>
      ) : (
        <Notice tone="caution" title="Check every figure before verifying">
          Compare the EPF rates (Third Schedule), the SOCSO, EIS and LINDUNG contribution schedules (PERKESO) and the MTD reliefs and brackets (LHDN specification for the year) with the official publications. Tables marked
          &ldquo;generated&rdquo; were computed from rates, not copied from PERKESO, and can differ from the official schedule by a few sen in some bands; import the official tables below. Payroll cannot be approved
          until a payroll approver verifies this rule set, and any later edit clears the verification.
        </Notice>
      )}
      {!r && (
        <Notice tone="negative" title="The stored rules are not valid">
          {parsed.error?.issues
            .slice(0, 5)
            .map((i) => `${i.path.join(".")}: ${i.message}`)
            .join("; ")}
        </Notice>
      )}

      {r && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="EPF (KWSP)" />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Under 60 — employee", value: pct(r.epf.belowAge60.employee) },
                  { label: "Under 60 — employer", value: `${pct(r.epf.belowAge60.employerLowWage)} up to ${formatMYR(r.epf.belowAge60.lowWageUpTo)}, then ${pct(r.epf.belowAge60.employerHighWage)}` },
                  { label: "60 and over, citizen", value: `employee ${pct(r.epf.age60Citizen.employee)}, employer ${pct(r.epf.age60Citizen.employer)}` },
                  { label: "60 and over, permanent resident", value: `employee ${pct(r.epf.age60PermanentResident.employee)}, employer ${pct(r.epf.age60PermanentResident.employer)}` },
                  { label: "Non-citizen", value: `employee ${pct(r.epf.foreign.employee)}, employer ${pct(r.epf.foreign.employer)}` },
                  { label: "No contribution up to", value: formatMYR(r.epf.noContributionUpTo) },
                  { label: "Wage bands", value: r.epf.bands.map((b) => `steps of ${formatMYR(b.step)} up to ${formatMYR(b.upTo)}`).join("; ") + "; exact wage above" },
                  { label: "Rounding", value: r.epf.roundUpToRinggit ? "Up to the next ringgit" : "To the sen" },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="SOCSO (PERKESO)" actions={origin(r.socso.tableOrigin)} />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Wage ceiling", value: formatMYR(r.socso.ceiling) },
                  { label: "First category (under 60)", value: `employer ${pct(r.socso.firstCategory.employer)}, employee ${pct(r.socso.firstCategory.employee)}` },
                  { label: "Second category (employment injury only)", value: `employer ${pct(r.socso.secondCategory.employer)}` },
                ]}
              />
              <BandTable rows={r.socso.table} cols={[{ key: "employer1", label: "Employer (1st)" }, { key: "employee1", label: "Employee (1st)" }, { key: "employer2", label: "Employer (2nd)" }]} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="EIS (PERKESO)" actions={origin(r.eis.tableOrigin)} />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Wage ceiling", value: formatMYR(r.eis.ceiling) },
                  { label: "Rates", value: `employer ${pct(r.eis.employer)}, employee ${pct(r.eis.employee)}` },
                  { label: "Ages covered", value: `${r.eis.minAge} to under ${r.eis.maxAge}` },
                ]}
              />
              <BandTable rows={r.eis.table} cols={[{ key: "employer", label: "Employer" }, { key: "employee", label: "Employee" }]} />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="LINDUNG 24 Jam" actions={r.lindung.enabled ? origin(r.lindung.tableOrigin) : <Badge>Off</Badge>} />
            <CardBody>
              <DefinitionList
                items={[
                  { label: "Scheme", value: r.lindung.enabled ? "Deducted from employees" : "Not deducted" },
                  { label: "Wage ceiling", value: formatMYR(r.lindung.ceiling) },
                  { label: "Employee rate", value: pct(r.lindung.employee) },
                ]}
              />
              <BandTable rows={r.lindung.table} cols={[{ key: "employee", label: "Employee" }]} />
            </CardBody>
          </Card>
          <Card className="lg:col-span-2">
            <CardHeader title="Monthly Tax Deduction (PCB / MTD)" description={`Minimum wage on record: ${formatMYR(r.minimumWage)} a month (used for warnings only).`} />
            <CardBody className="grid gap-6 lg:grid-cols-2">
              <DefinitionList
                items={[
                  { label: "Individual relief", value: formatMYR(r.pcb.individualRelief) },
                  { label: "Spouse relief (category 2)", value: formatMYR(r.pcb.spouseRelief) },
                  { label: "Child relief per unit", value: formatMYR(r.pcb.childRelief) },
                  { label: "Disabled individual / spouse", value: `${formatMYR(r.pcb.disabledRelief)} / ${formatMYR(r.pcb.disabledSpouseRelief)}` },
                  { label: "EPF relief cap (yearly)", value: formatMYR(r.pcb.epfReliefCap) },
                  { label: "Non-resident rate", value: pct(r.pcb.nonResidentRate) },
                  { label: "Minimum deduction", value: formatMYR(r.pcb.minimumDeduction) },
                ]}
              />
              <div className="overflow-auto rounded-[14px] bg-white">
                <Table>
                  <thead>
                    <tr>
                      <th className="r">Chargeable income from (M)</th>
                      <th className="r">Rate (R)</th>
                      <th className="r">B, cat. 1 & 3</th>
                      <th className="r">B, cat. 2</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.pcb.brackets.map((b) => (
                      <tr key={b.from}>
                        <td className="r num">{formatMYR(b.from)}</td>
                        <td className="r num">{pct(b.rate)}</td>
                        <td className="r num">{formatMYR(b.b13)}</td>
                        <td className="r num">{formatMYR(b.b2)}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </div>
            </CardBody>
          </Card>
        </div>
      )}

      {rs.sources && (
        <Card>
          <CardHeader title="Sources and notes" />
          <CardBody>
            <p className="whitespace-pre-wrap text-[12.5px] leading-relaxed text-graphite">{rs.sources}</p>
          </CardBody>
        </Card>
      )}

      <div className="grid gap-5 lg:grid-cols-2">
        {approver && prepared && (
          <Notice tone="info" title="Verification by someone else">
            You created or changed this rule set, so another payroll approver (a Finance Manager, a Director or the Super Administrator) checks it against the official documents.
          </Notice>
        )}
        {approver && !prepared && (
          <Card>
            <CardHeader title={rs.status === "verified" ? "Verify again" : "Mark as verified"} description="Record which official documents you compared it with, and their dates. Recorded in the audit log." />
            <CardBody>
              <EntityForm
                url={`/api/hr/rule-sets/${id}`}
                extra={{ action: "verify" }}
                submitLabel="Mark as verified"
                columns={1}
                fields={[{ name: "note", label: "Checked against", type: "textarea", required: true, placeholder: "e.g. KWSP Third Schedule (Oct 2025), PERKESO contribution schedules (Jun 2026), LHDN MTD specification 2026" }]}
              />
            </CardBody>
          </Card>
        )}
        {manage && (
          <Card>
            <CardHeader title="Import an official contribution table" description="Paste rows from the PERKESO schedule: upper wage limit of each band, then the amounts. Header lines are ignored. Importing clears verification." />
            <CardBody>
              <EntityForm
                url={`/api/hr/rule-sets/${id}`}
                extra={{ action: "import" }}
                submitLabel="Import table"
                columns={1}
                initial={{ kind: "socso" }}
                fields={[
                  {
                    name: "kind",
                    label: "Table",
                    type: "select",
                    required: true,
                    options: [
                      { value: "socso", label: "SOCSO — upTo, employer (1st), employee (1st), employer (2nd)" },
                      { value: "eis", label: "EIS — upTo, employer, employee" },
                      { value: "lindung", label: "LINDUNG — upTo, employee" },
                    ],
                  },
                  { name: "text", label: "Rows", type: "textarea", required: true, placeholder: "30, 0.40, 0.10, 0.30\n50, 0.70, 0.20, 0.50\n…", rows: 8 },
                ]}
              />
            </CardBody>
          </Card>
        )}
      </div>

      {manage && (
        <Card>
          <CardHeader
            title="Edit rule set"
            description="Advanced: the full rule set as JSON. Saving validates every field and clears verification. A rule set used by an approved run keeps its effective date."
            actions={
              usedBy.length === 0 ? (
                <ActionButton url={`/api/hr/rule-sets/${id}`} method="DELETE" variant="ghost" size="sm" confirm={`Delete ${rs.name}?`}>
                  Delete
                </ActionButton>
              ) : undefined
            }
          />
          <CardBody>
            <details>
              <summary className="cursor-pointer text-[13px] font-semibold text-ink">Open editor</summary>
              <div className="mt-4">
                <EntityForm
                  url={`/api/hr/rule-sets/${id}`}
                  method="PUT"
                  submitLabel="Save as draft"
                  initial={{ name: rs.name, effectiveFrom: rs.effectiveFrom, rules: JSON.stringify(rs.rules, null, 2), sources: rs.sources ?? "" }}
                  fields={[
                    { name: "name", label: "Name", required: true },
                    { name: "effectiveFrom", label: "Effective from", type: "date", required: true },
                    { name: "rules", label: "Rules (JSON)", type: "textarea", required: true, span: 2, rows: 24 },
                    { name: "sources", label: "Sources and notes", type: "textarea", span: 2, rows: 6 },
                  ]}
                />
              </div>
            </details>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
