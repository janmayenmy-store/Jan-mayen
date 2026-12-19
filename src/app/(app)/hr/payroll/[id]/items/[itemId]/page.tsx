import Link from "next/link";
import { notFound } from "next/navigation";
import { and, asc, eq } from "drizzle-orm";
import { ArrowLeft, Download } from "lucide-react";
import { ActionButton } from "@/components/forms/action-button";
import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, LinkButton, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatMYR, formatNumber, fromSen, toSen } from "@/lib/money";
import { label } from "@/lib/status";
import { payItemTypes } from "@/lib/services/hr-queries";
import { periodLabel } from "@/lib/services/payroll/payroll";

export const metadata = { title: "Payroll item" };

type Profile = {
  employeeNo?: string;
  fullName?: string;
  department?: string | null;
  position?: string | null;
  residency?: string;
  ageAtMonthEnd?: number | null;
  pcbCategory?: number;
  childReliefUnits?: number;
  taxResident?: boolean;
  paymentMethod?: string;
};

const SOURCE: Record<string, string> = { basic: "Basic salary", recurring: "Recurring item", manual: "Added in this run", claim: "Expense claim", unpaid_leave: "Unpaid leave" };
const TRACE_TITLES: Record<string, string> = { epf: "EPF", socso: "SOCSO", eis: "EIS", lindung: "LINDUNG", hrd: "HRD Corp levy", pcb: "MTD (PCB)" };
/** The database stores the working as JSONB, which does not keep key order; this restores the order of the calculation. */
const TRACE_ORDER: Record<string, string[]> = {
  epf: ["wage", "contribution basis", "rates", "employee", "employer", "employee EPF on additional pay"],
  socso: ["wage", "category", "table band up to", "employee", "employer"],
  eis: ["wage", "table band up to", "employee", "employer"],
  lindung: ["wage", "table band up to", "employee"],
  hrd: ["wage", "rate", "levy"],
  pcb: [
    "method",
    "n",
    "ΣY (previous gross)",
    "K (previous EPF, capped)",
    "Y1",
    "K1",
    "K2 (estimated future EPF)",
    "Yt",
    "Kt",
    "Reliefs (D+S+Du+Su+QC+LP)",
    "P",
    "M",
    "R (%)",
    "B",
    "Annual tax",
    "Z (previous zakat)",
    "X (previous MTD)",
    "MTD normal",
    "MTD additional",
    "note",
    "Zakat this month",
    "Net MTD",
  ],
};
const ordered = (section: string, t: Record<string, unknown>) => {
  const order = TRACE_ORDER[section] ?? [];
  const rank = (k: string) => (order.indexOf(k) === -1 ? order.length : order.indexOf(k));
  return Object.entries(t).sort(([a], [b]) => rank(a) - rank(b));
};

function traceValue(v: unknown): string {
  if (v === null || v === undefined) return "—";
  if (typeof v === "number") return formatNumber(v);
  if (typeof v === "object") return Object.entries(v as Record<string, unknown>).map(([k, x]) => `${k} ${typeof x === "number" ? formatNumber(x) : String(x)}`).join(", ");
  return String(v);
}

export default async function PayrollItemPage({ params }: { params: Promise<{ id: string; itemId: string }> }) {
  const user = await requireUser("payroll.view");
  const { id, itemId } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id) || !/^[0-9a-f-]{36}$/i.test(itemId)) notFound();
  const [row] = await db()
    .select({ item: schema.payrollItems, run: schema.payrollRuns })
    .from(schema.payrollItems)
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.payrollItems.runId))
    .where(and(eq(schema.payrollItems.id, itemId), eq(schema.payrollItems.runId, id)))
    .limit(1);
  if (!row) notFound();
  const { item: it, run } = row;
  const p = it.profile as Profile;
  const editable = run.status === "draft" && can(user.role, "payroll.manage");
  const [lines, types, siblings] = await Promise.all([
    db().select().from(schema.payrollItemLines).where(eq(schema.payrollItemLines.itemId, itemId)).orderBy(asc(schema.payrollItemLines.sortOrder), asc(schema.payrollItemLines.description)),
    editable ? payItemTypes() : Promise.resolve([]),
    db().select({ id: schema.payrollItems.id, profile: schema.payrollItems.profile }).from(schema.payrollItems).where(eq(schema.payrollItems.runId, id)),
  ]);
  const order = siblings.sort((a, b) => String((a.profile as Profile).employeeNo).localeCompare(String((b.profile as Profile).employeeNo)));
  const at = order.findIndex((s) => s.id === itemId);
  const prev = at > 0 ? order[at - 1] : null;
  const next = at >= 0 && at < order.length - 1 ? order[at + 1] : null;
  const trace = (it.trace ?? {}) as Record<string, unknown>;
  const byKind = (k: string) => lines.filter((l) => l.kind === k);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <Link href={`/hr/payroll/${id}`} className="mb-2 inline-flex items-center gap-1 text-[12.5px] font-medium text-mist hover:text-ink">
            <ArrowLeft size={14} aria-hidden /> {run.runNo} · {periodLabel(run.periodYear, run.periodMonth)}
          </Link>
          <h2 className="flex flex-wrap items-center gap-3 text-[22px] font-bold tracking-tight text-ink">
            {p.fullName} <span className="num text-[15px] font-semibold text-mist">{p.employeeNo}</span>
            <Badge tone={run.status === "draft" ? "caution" : run.status === "void" ? "neutral" : "positive"}>{label(run.status)}</Badge>
          </h2>
          <p className="mt-1 text-[13px] text-mist">
            {[
              p.position,
              p.department,
              label(p.residency ?? ""),
              p.ageAtMonthEnd != null ? `age ${p.ageAtMonthEnd}` : "no date of birth",
              `MTD category ${p.pcbCategory}${p.childReliefUnits ? `, ${p.childReliefUnits} child relief units` : ""}`,
              p.taxResident === false && "non-resident for tax",
            ]
              .filter(Boolean)
              .join(" · ")}
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          {prev && (
            <LinkButton href={`/hr/payroll/${id}/items/${prev.id}`} size="sm">
              ← {(prev.profile as Profile).employeeNo}
            </LinkButton>
          )}
          {next && (
            <LinkButton href={`/hr/payroll/${id}/items/${next.id}`} size="sm">
              {(next.profile as Profile).employeeNo} →
            </LinkButton>
          )}
          <a href={`/api/payroll/payslips/${itemId}`} className="inline-flex h-8 items-center gap-1.5 rounded-full bg-ink px-3.5 text-[12.5px] font-semibold text-white hover:bg-charcoal">
            <Download size={14} aria-hidden /> Payslip PDF{run.status === "draft" ? " (draft)" : ""}
          </a>
        </div>
      </div>

      {it.warnings.length > 0 && (
        <Notice tone="caution" title="Check before approving">
          <ul className="list-disc space-y-1 pl-5">
            {it.warnings.map((w) => (
              <li key={w}>{w}</li>
            ))}
          </ul>
        </Notice>
      )}

      <div className="grid gap-5 lg:grid-cols-[1.4fr_1fr] lg:items-start">
        <Card>
          <CardHeader title="Pay lines" description={`${it.daysPaid} of ${it.daysInMonth} days paid${Number(it.unpaidLeaveDays) > 0 ? `, ${formatNumber(it.unpaidLeaveDays)} days unpaid leave` : ""}.`} />
          <CardBody className="p-0">
            <Table>
              <thead>
                <tr>
                  <th>Item</th>
                  <th>Source</th>
                  <th>Treatment</th>
                  <th className="r">Amount</th>
                  {editable && <th />}
                </tr>
              </thead>
              <tbody>
                {(["earning", "deduction", "relief"] as const).flatMap((k) =>
                  byKind(k).map((l) => (
                    <tr key={l.id}>
                      <td>
                        {l.description}
                        <div className="text-[11.5px] text-mist">
                          {l.code} · {label(l.kind)}
                        </div>
                      </td>
                      <td className="text-[12.5px] text-graphite">{SOURCE[l.source] ?? l.source}</td>
                      <td className="text-[11.5px] text-mist">
                        {l.kind === "earning"
                          ? [l.epf && "EPF", l.socso && "SOCSO", l.eis && "EIS", l.hrd && "HRD", l.pcb === "exempt" ? "Not taxable" : l.pcb === "additional" ? "Additional pay (MTD)" : "Taxable"].filter(Boolean).join(" · ")
                          : l.kind === "relief"
                            ? "TP1 relief for MTD only — not paid"
                            : `Posted to ${l.accountCode}`}
                      </td>
                      <td className={`r num ${l.kind === "deduction" || Number(l.amount) < 0 ? "text-negative" : ""}`}>
                        {l.kind === "deduction" ? "−" : ""}
                        {formatMYR(l.amount)}
                      </td>
                      {editable && (
                        <td className="r">
                          {l.source === "manual" && (
                            <ActionButton url={`/api/payroll/runs/${id}/items/${itemId}?lineId=${l.id}`} method="DELETE" size="sm" variant="ghost" confirm={`Remove ${l.description}?`}>
                              Remove
                            </ActionButton>
                          )}
                        </td>
                      )}
                    </tr>
                  )),
                )}
              </tbody>
            </Table>
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Summary" />
          <CardBody className="space-y-5">
            <DefinitionList
              items={[
                { label: "Gross pay", value: formatMYR(it.grossPay) },
                { label: "Of which additional (bonus, arrears)", value: formatMYR(it.grossAdditional) },
                { label: "EPF — employee", value: formatMYR(it.epfEmployee) },
                { label: "EPF — employer", value: formatMYR(it.epfEmployer) },
                { label: "SOCSO — employee", value: formatMYR(it.socsoEmployee) },
                { label: "SOCSO — employer", value: formatMYR(it.socsoEmployer) },
                { label: "EIS — employee", value: formatMYR(it.eisEmployee) },
                { label: "EIS — employer", value: formatMYR(it.eisEmployer) },
                { label: "LINDUNG 24/7 — employee", value: formatMYR(it.lindungEmployee) },
                { label: "HRD Corp levy", value: formatMYR(it.hrdLevy) },
                { label: "MTD (PCB)", value: `${formatMYR(it.pcb)}${it.pcbOverride !== null ? " — LHDN figure entered" : ""}` },
                { label: "Zakat", value: formatMYR(it.zakat) },
                { label: "Other deductions", value: formatMYR(it.otherDeductions) },
                { label: "Reimbursements (not taxed)", value: formatMYR(it.reimbursements) },
              ]}
            />
            <div className="flex items-end justify-between border-t border-line pt-4">
              <div>
                <div className="text-[12.5px] font-medium text-mist">Net pay</div>
                <div className="num text-[24px] font-bold text-ink">{formatMYR(it.netPay)}</div>
              </div>
              <div className="text-right">
                <div className="text-[12.5px] font-medium text-mist">Employer cost</div>
                <div className="num text-[16px] font-semibold text-ink">{formatMYR(it.employerCost)}</div>
              </div>
            </div>
          </CardBody>
        </Card>
      </div>

      {editable && (
        <div className="grid gap-5 lg:grid-cols-2">
          <Card>
            <CardHeader title="Add a one-off item" description="Bonus, commission, overtime, arrears, advance recovery, CP38 and the like. Recurring items belong on the employee record." />
            <CardBody>
              <EntityForm
                url={`/api/payroll/runs/${id}/items/${itemId}`}
                submitLabel="Add and recalculate"
                fields={[
                  {
                    name: "itemTypeId",
                    label: "Pay item",
                    type: "select",
                    required: true,
                    options: types.filter((t) => t.isActive && !["BASIC", "UNPAID"].includes(t.code)).map((t) => ({ value: t.id, label: `${t.name} (${label(t.kind)})` })),
                    span: 2,
                  },
                  { name: "description", label: "Description on payslip", placeholder: "Defaults to the item name" },
                  { name: "amount", label: "Amount (RM)", type: "money", required: true },
                ]}
              />
            </CardBody>
          </Card>
          <Card>
            <CardHeader title="MTD figure and notes" description="If LHDN's e-PCB calculator gives a different MTD (for example for benefits in kind or other reliefs), enter it here. Leave blank to use the calculated figure." />
            <CardBody>
              <EntityForm
                url={`/api/payroll/runs/${id}/items/${itemId}`}
                method="PATCH"
                submitLabel="Save"
                initial={{ pcbOverride: it.pcbOverride ?? "", notes: it.notes ?? "" }}
                fields={[
                  { name: "pcbOverride", label: "MTD from LHDN (RM)", type: "money", min: 0, hint: "Replaces the calculated MTD for this month" },
                  { name: "notes", label: "Notes", type: "textarea", span: 2 },
                ]}
              />
            </CardBody>
          </Card>
        </div>
      )}
      {!editable && it.notes && <p className="text-[12.5px] text-mist">Notes: {it.notes}</p>}

      <Card>
        <CardHeader title="Working" description="How each statutory figure was reached, from the rule set captured when the run was calculated." />
        <CardBody className="grid gap-5 md:grid-cols-2">
          {Object.entries(TRACE_TITLES).map(([k, title]) => {
            const t = trace[k];
            return (
              <div key={k} className="rounded-[18px] bg-white p-4">
                <div className="mb-2 text-[13px] font-semibold text-ink">{title}</div>
                {t === undefined || t === null ? (
                  <p className="text-[12.5px] text-mist">—</p>
                ) : typeof t === "string" ? (
                  <p className="text-[12.5px] text-mist">{t}</p>
                ) : (
                  <dl className="space-y-1">
                    {ordered(k, t as Record<string, unknown>).map(([key, v]) => (
                      <div key={key} className="flex justify-between gap-4 text-[12.5px]">
                        <dt className="text-graphite">{key}</dt>
                        <dd className="num text-right font-medium text-ink">{traceValue(v)}</dd>
                      </div>
                    ))}
                  </dl>
                )}
              </div>
            );
          })}
        </CardBody>
      </Card>
      <p className="text-[11.5px] text-mist">Amounts in RM. Wages subject to EPF {formatMYR(it.epfWage)}, SOCSO/EIS {formatMYR(it.socsoWage)}, HRD {formatMYR(it.hrdWage)}; reliefs claimed {formatMYR(it.reliefs)}; employee EPF on additional pay {formatMYR(fromSen(toSen(it.epfOnAdditional)))}.</p>
    </div>
  );
}
