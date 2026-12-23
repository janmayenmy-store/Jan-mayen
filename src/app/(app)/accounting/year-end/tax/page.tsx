import Link from "next/link";
import { ExportLinks } from "@/components/export-links";
import { ActionButton } from "@/components/forms/action-button";
import { TaxInputsForm } from "@/components/accounting/tax-forms";
import { Badge, Button, Card, CardBody, CardHeader, EmptyState, LinkButton, Notice, Select, Stat, Table } from "@/components/ui";
import { can } from "@/lib/auth/rbac";
import { requireUser } from "@/lib/auth/session";
import { cn } from "@/lib/cn";
import { formatDate, formatDateTime, formatPeriod } from "@/lib/dates";
import { formatValue, type Sheet } from "@/lib/export";
import { formatMYR } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { taxComputation, taxComputationDoc, taxYearOptions, type TaxIssue } from "@/lib/services/tax-computation";

export const metadata = { title: "Tax computation" };

const STATUS_LABEL = { draft: "Draft", final: "Final", reopened: "Reopened" } as const;

function IssueRow({ i }: { i: TaxIssue }) {
  return (
    <li className="flex items-start gap-3 py-2.5">
      <Badge tone={i.level === "block" ? "negative" : "caution"} className="mt-0.5 w-[68px] justify-center">
        {i.level === "block" ? "Must fix" : "Check"}
      </Badge>
      <span className="text-[13px] text-graphite">
        {i.message}
        {i.href && (
          <>
            {" "}
            <Link href={i.href} className="font-semibold text-ink hover:underline">
              Open
            </Link>
          </>
        )}
      </span>
    </li>
  );
}

/** A report table as the exports print it; amounts right-aligned, totals and headings in bold. */
function SheetTable({ sheet }: { sheet: Sheet }) {
  return (
    <Table>
      <thead>
        <tr>
          {sheet.columns.map((c) => (
            <th key={c.key} className={cn(c.format && c.format !== "text" && "r")}>
              {c.label}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {sheet.rows.map((r, i) => (
          <tr key={i} className={cn((r.kind === "total" || r.kind === "heading") && "font-semibold", r.kind === "total" && "bg-paper")}>
            {sheet.columns.map((c) => (
              <td key={c.key} className={cn(c.format && c.format !== "text" ? "r num whitespace-nowrap" : "", c.key === "item" && "whitespace-pre-wrap", c.key === "detail" && "text-[12px] text-graphite")}>
                {r[c.key] === null || r[c.key] === undefined || r[c.key] === "" ? "" : formatValue(r[c.key], c.format)}
              </td>
            ))}
          </tr>
        ))}
      </tbody>
    </Table>
  );
}

export default async function TaxComputationPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("accounting.view");
  const params = await readParams(searchParams);
  const { years, year } = await taxYearOptions(params.yearEnd);
  if (!year) {
    return (
      <Card>
        <CardBody>
          <EmptyState title="No financial years yet" description="A tax computation is made for a financial year once entries are posted to the ledger." />
        </CardBody>
      </Card>
    );
  }
  const c = await taxComputation(year.end);
  const r = c.result;
  const doc = taxComputationDoc(c);
  const final = c.record?.status === "final";
  const mayManage = can(user.role, "accounting.manage");
  const mayFinalise = can(user.role, "accounting.lock");
  const mayReopen = can(user.role, "accounting.reopen_year");
  const blocking = c.issues.filter((i) => i.level === "block");
  const caSheet = doc.sheets.find((s) => s.name === "Capital allowances")!;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <p className="max-w-3xl text-[13px] text-graphite">
          The income tax computation for a financial year (the basis period of the year of assessment), with the capital allowance schedule, for the tax agent. It uses only the rates, account treatments and allowance rates
          confirmed in the tax settings; nothing is assumed.
        </p>
        <div className="flex flex-wrap gap-2">
          <LinkButton href={`/accounting/year-end/tax/settings?yearEnd=${year.end}`}>Tax settings</LinkButton>
          <LinkButton href={`/accounting/year-end?year=${year.end}`}>Year-end close</LinkButton>
        </div>
      </div>

      <form className="flex flex-wrap items-end gap-2" action="/accounting/year-end/tax">
        <label className="text-[12.5px] text-graphite">
          <span className="mb-1 block font-semibold text-ink">Financial year</span>
          <Select name="yearEnd" defaultValue={year.end} className="min-w-[280px]">
            {years.map((y) => (
              <option key={y.end} value={y.end}>
                {formatPeriod(y)} · YA {y.end.slice(0, 4)}
                {y.status ? ` · ${STATUS_LABEL[y.status]}` : ""}
              </option>
            ))}
          </Select>
        </label>
        <Button type="submit">Show</Button>
      </form>

      <Card>
        <CardBody className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <Stat label="Net profit per accounts" value={formatMYR(r.profit)} />
        <Stat label={r.adjustedIncome >= 0 ? "Adjusted income" : "Adjusted loss"} value={formatMYR(r.adjustedIncome)} />
        <Stat label="Capital allowances used" value={formatMYR(r.caUsed)} sub={`Unabsorbed c/f ${formatMYR(r.unabsorbedCaCf)}`} />
        <Stat label="Chargeable income" value={formatMYR(r.chargeableIncome)} sub={`Losses c/f ${formatMYR(r.lossesCf)}`} />
        <Stat label={`Tax, YA ${r.yearOfAssessment}`} value={r.tax === null ? "No rates" : formatMYR(r.tax)} sub={final ? "Final" : "Draft"} />
        </CardBody>
      </Card>

      {final ? (
        <Notice tone="positive" title="Final">
          Finalised{c.record?.finalisedBy ? ` by ${c.record.finalisedBy}` : ""}
          {c.record?.finalisedAt ? ` on ${formatDateTime(c.record.finalisedAt)}` : ""}. The figures below are stored as they were then and cannot change; a Director or the Super Administrator can reopen it.
        </Notice>
      ) : (
        <Notice tone="info" title="Draft">
          Worked out afresh from the ledger, the fixed-asset register and the tax settings each time this page opens. Finalise it once the year is closed and nothing below is marked &ldquo;Must fix&rdquo;.
        </Notice>
      )}

      {c.issues.length > 0 && (
        <Card>
          <CardHeader title="Open points" description={blocking.length ? `${blocking.length} must be resolved before the computation can be finalised.` : "Worth checking; they do not stop finalising."} />
          <CardBody>
            <ul className="divide-y divide-line">
              {[...c.issues]
                .sort((a, b) => (a.level === "block" ? 0 : 1) - (b.level === "block" ? 0 : 1))
                .map((i, k) => (
                  <IssueRow key={k} i={i} />
                ))}
            </ul>
          </CardBody>
        </Card>
      )}

      <div className="grid gap-5 xl:grid-cols-[1.4fr_1fr] xl:items-start">
        <Card>
          <CardHeader
            title="Computation"
            description={`Year of assessment ${r.yearOfAssessment} · basis period ${formatPeriod({ start: r.yearStart, end: r.yearEnd })}`}
            actions={<ExportLinks href={`/api/accounting/tax/computations/export?yearEnd=${year.end}`} formats={["xlsx", "pdf"]} />}
          />
          <CardBody className="p-0">
            <SheetTable sheet={doc.sheets[0]} />
          </CardBody>
        </Card>

        <div className="space-y-5">
          <Card>
            <CardHeader title="Finalise" />
            <CardBody className="space-y-3 text-[13px] text-graphite">
              {final ? (
                <>
                  <p>Chargeable income {formatMYR(r.chargeableIncome)}; tax {formatMYR(r.tax)}. The next year&rsquo;s computation brings forward its losses, unabsorbed allowances and residual expenditure.</p>
                  {mayReopen && c.canReopen && (
                    <ActionButton
                      url={`/api/accounting/tax/computations/${c.record!.id}/reopen`}
                      variant="danger"
                      confirm={`Reopen the tax computation for the year ended ${formatDate(year.end)}? It is kept on record as reopened, and a new draft starts from the same inputs.`}
                      prompt="Why is the tax computation being reopened? (kept with the record and in the audit log)"
                    >
                      Reopen the computation
                    </ActionButton>
                  )}
                  {!c.canReopen && <p className="text-[11.5px] text-mist">Only the latest final computation can be reopened.</p>}
                  {c.canReopen && !mayReopen && <p className="text-[11.5px] text-mist">A Director or the Super Administrator can reopen it.</p>}
                </>
              ) : mayFinalise ? (
                c.canFinalise ? (
                  <ActionButton
                    url="/api/accounting/tax/computations/finalise"
                    body={{ yearEnd: year.end }}
                    variant="primary"
                    confirm={`Finalise the tax computation for the year ended ${formatDate(year.end)}? Chargeable income ${formatMYR(r.chargeableIncome)}, tax ${formatMYR(r.tax)}. The result is stored and cannot change unless a Director reopens it.`}
                  >
                    Finalise
                  </ActionButton>
                ) : (
                  <p>Resolve the {blocking.length === 1 ? "point" : `${blocking.length} points`} marked &ldquo;Must fix&rdquo; to finalise.</p>
                )
              ) : (
                <p className="text-mist">A Finance Manager, a Director or the Super Administrator finalises the computation.</p>
              )}
            </CardBody>
          </Card>

          <Card>
            <CardHeader title="For the tax agent" />
            <CardBody className="space-y-3">
              <p className="text-[12.5px] text-graphite">Every report for the year in one file: statements, trial balance, equity, fixed asset schedule, this computation, bank reconciliations, stock, payables, purchases, SST and the general ledger.</p>
              <ExportLinks href={`/api/accounting/year-end/pack?yearEnd=${year.end}`} formats={["xlsx", "pdf"]} label="Year-end pack" />
              <ExportLinks href={`/api/accounting/assets/schedule?yearEnd=${year.end}`} formats={["xlsx", "pdf"]} label="Fixed asset schedule" />
            </CardBody>
          </Card>

          {c.history.length > 0 && (
            <Card>
              <CardHeader title="Reopened computations" description="Kept on record; they cannot be changed." />
              <CardBody className="p-0">
                <Table>
                  <thead>
                    <tr>
                      <th>Reopened</th>
                      <th className="r">Tax then</th>
                      <th>Reason</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.history.map((h) => (
                      <tr key={h.id}>
                        <td>
                          {formatDateTime(h.reopenedAt)}
                          <span className="block text-[11.5px] text-mist">{h.reopenedBy}</span>
                        </td>
                        <td className="r num">{formatMYR(h.tax)}</td>
                        <td className="text-[12.5px]">{h.reopenReason}</td>
                      </tr>
                    ))}
                  </tbody>
                </Table>
              </CardBody>
            </Card>
          )}
        </div>
      </div>

      <Card>
        <CardHeader title="Capital allowances" description={caSheet.note} />
        <CardBody className="p-0">
          {r.ca.assets.length ? (
            <Table>
              <thead>
                <tr>
                  <th>Asset</th>
                  <th className="r !whitespace-normal">Qualifying expenditure</th>
                  <th className="r !whitespace-normal">Residual b/f</th>
                  <th className="r">IA</th>
                  <th className="r">AA</th>
                  <th className="r !whitespace-normal">Small value</th>
                  <th className="r !whitespace-normal">Balancing allowance</th>
                  <th className="r !whitespace-normal">Balancing charge</th>
                  <th className="r !whitespace-normal">Residual c/f</th>
                </tr>
              </thead>
              <tbody>
                {r.ca.assets.map((a) => (
                  <tr key={a.assetId} className="[&>td.r]:whitespace-nowrap">
                    <td className="min-w-[220px]">
                      <Link href={`/accounting/assets/${a.assetId}`} className="font-semibold hover:underline">
                        {a.assetNo}
                      </Link>{" "}
                      {a.name}
                      <span className="block text-[11.5px] text-mist">
                        {a.category}
                        {a.initialPct !== null ? ` · IA ${a.initialPct}%, AA ${a.annualPct}%` : ""}
                      </span>
                      <span className="block text-[11.5px] text-mist">
                        Acquired {formatDate(a.acquisitionDate)}
                        {a.disposalDate ? `; disposed of ${formatDate(a.disposalDate)}` : ""}
                      </span>
                      {a.note && <span className="block text-[11.5px] text-mist">{a.note.charAt(0).toUpperCase() + a.note.slice(1)}</span>}
                    </td>
                    <td className="r num">{formatMYR(a.qe)}</td>
                    <td className="r num">{a.residualBf === null ? <span className="text-mist">New</span> : formatMYR(a.residualBf)}</td>
                    <td className="r num">{a.initial ? formatMYR(a.initial) : ""}</td>
                    <td className="r num">{a.annual ? formatMYR(a.annual) : ""}</td>
                    <td className="r num">{a.smallValue ? formatMYR(a.smallValue) : ""}</td>
                    <td className="r num">{a.balancingAllowance ? formatMYR(a.balancingAllowance) : ""}</td>
                    <td className="r num">{a.balancingCharge ? formatMYR(a.balancingCharge) : ""}</td>
                    <td className="r num">{formatMYR(a.residualCf)}</td>
                  </tr>
                ))}
                <tr className="bg-paper font-semibold [&>td.r]:whitespace-nowrap">
                  <td>Total</td>
                  <td className="r num">{formatMYR(r.ca.assets.reduce((s, a) => s + Math.round(a.qe * 100), 0) / 100)}</td>
                  <td className="r num">{formatMYR(r.ca.assets.reduce((s, a) => s + Math.round((a.residualBf ?? 0) * 100), 0) / 100)}</td>
                  <td className="r num">{formatMYR(r.ca.initial)}</td>
                  <td className="r num">{formatMYR(r.ca.annual)}</td>
                  <td className="r num">{formatMYR(r.ca.smallValue)}</td>
                  <td className="r num">{formatMYR(r.ca.balancingAllowance)}</td>
                  <td className="r num">{formatMYR(r.ca.balancingCharge)}</td>
                  <td className="r num">{formatMYR(r.ca.assets.reduce((s, a) => s + Math.round(a.residualCf * 100), 0) / 100)}</td>
                </tr>
              </tbody>
            </Table>
          ) : (
            <CardBody>
              <p className="text-[13px] text-mist">No assets in the register were held in this year.</p>
            </CardBody>
          )}
        </CardBody>
      </Card>

      {!final && mayManage && (
        <Card>
          <CardHeader
            title="Draft inputs"
            description={
              r.broughtForward?.from === "previous"
                ? `Losses, unabsorbed allowances and residual expenditure come from the final computation for the year ended ${formatDate(r.broughtForward.yearEnd)}.`
                : r.broughtForward?.from === "inputs"
                  ? "This is the first computation in the ERP: enter the amounts brought forward from the tax agent's last computation."
                  : undefined
            }
          />
          <CardBody>
            <TaxInputsForm key={c.record?.id ?? "new"} yearEnd={year.end} initial={c.inputs} firstComputation={r.broughtForward?.from === "inputs"} />
          </CardBody>
        </Card>
      )}
    </div>
  );
}
