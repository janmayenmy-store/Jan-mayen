import Link from "next/link";
import { notFound } from "next/navigation";
import { Download } from "lucide-react";
import { KpiCard } from "@/components/charts/kpi";
import { ActionButton } from "@/components/forms/action-button";
import { Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime } from "@/lib/dates";
import { formatValue, type ReportDoc } from "@/lib/export";
import { buildBusinessReport, type ReportType } from "@/lib/services/reports/build";
import { getReportRun } from "@/lib/services/reports/history";

export const metadata = { title: "Report" };

/** KPIs where a fall is the good direction. */
const DOWN_IS_GOOD = /discount|return|spend|expense|cost/i;
const ROW_LIMIT = 100;

export default async function ReportRunPage({ params }: { params: Promise<{ id: string }> }) {
  const user = await requireUser("reports.view");
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) notFound();
  const run = await getReportRun(id);
  if (!run) notFound();
  const fin = can(user.role, "reports.financial");
  const canGenerate = can(user.role, "reports.generate");

  if (run.status !== "ready" || !run.data) {
    return (
      <div className="space-y-6">
        <Link href="/reports" className="text-[12.5px] text-mist hover:text-ink">
          ← Reports
        </Link>
        <Notice tone={run.status === "failed" ? "negative" : "info"} title={run.status === "failed" ? "This report failed" : "This report is still being generated"}>
          {run.error ?? "Refresh in a moment."}
        </Notice>
        {canGenerate && (
          <ActionButton url="/api/reports/generate" body={{ type: run.reportType, from: run.periodStart, to: run.periodEnd }} variant="primary">
            Try again
          </ActionButton>
        )}
      </div>
    );
  }

  // Stored runs include financial sections; roles without reports.financial see the report rebuilt without them.
  const doc = fin ? (run.data as ReportDoc) : await buildBusinessReport(run.reportType as ReportType, { start: run.periodStart, end: run.periodEnd }, { financials: false });

  return (
    <div className="space-y-6">
      <Link href="/reports" className="text-[12.5px] text-mist hover:text-ink">
        ← Reports
      </Link>

      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-[20px] font-semibold tracking-tight text-ink">{doc.title}</h2>
          {doc.subtitle && <p className="mt-1 text-[12.5px] text-mist">{doc.subtitle}</p>}
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {(["pdf", "xlsx"] as const).map((f) => (
            <a key={f} href={`/api/reports/runs/${id}/download?format=${f}`} className="inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-white px-4 text-[12.5px] font-medium text-ink hover:bg-fog">
              <Download size={13} aria-hidden /> {f === "pdf" ? "PDF" : "Excel"}
            </a>
          ))}
          {canGenerate && (
            <ActionButton url="/api/reports/generate" body={{ type: run.reportType, from: run.periodStart, to: run.periodEnd }} confirm="Generate this report again with the latest data? The saved copy is replaced.">
              Regenerate
            </ActionButton>
          )}
        </div>
      </div>

      <Notice tone="info">
        {fin
          ? `Saved ${formatDateTime(run.createdAt)}${run.user ? ` by ${run.user}` : " by the scheduler"}. Figures are as they were then; later refunds, syncs or postings are not included until the report is regenerated.`
          : "Built from current data without profit figures, which your role does not include."}
        {run.emailedTo?.length ? ` Emailed to ${run.emailedTo.length} recipient${run.emailedTo.length === 1 ? "" : "s"}.` : ""}
      </Notice>

      <Card>
        <CardBody>
          <DefinitionList items={doc.meta.map((m) => ({ label: m.label, value: m.value }))} />
        </CardBody>
      </Card>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        {doc.kpis.map((k) => (
          <KpiCard
            key={k.label}
            label={k.label}
            value={formatValue(k.value, k.format)}
            current={k.value}
            previous={k.previous ?? null}
            upIsGood={!DOWN_IS_GOOD.test(k.label)}
            compareLabel={k.previous !== undefined ? `previous ${formatValue(k.previous, k.format)}` : undefined}
            hint={k.note}
          />
        ))}
      </div>

      {doc.sheets.map((s) => (
        <Card key={s.name}>
          <CardHeader
            title={s.name}
            description={`${s.rows.length} row${s.rows.length === 1 ? "" : "s"}${s.rows.length > ROW_LIMIT ? `; first ${ROW_LIMIT} shown, all in Excel` : ""}${s.note ? ` · ${s.note}` : ""}`}
            actions={
              <a href={`/api/reports/runs/${id}/download?format=csv&sheet=${encodeURIComponent(s.name)}`} className="text-[12px] font-medium text-graphite hover:text-ink">
                CSV
              </a>
            }
          />
          <CardBody className="p-0">
            {s.rows.length === 0 ? (
              <p className="px-6 py-6 text-[12.5px] text-mist">No rows for this period.</p>
            ) : (
              <Table>
                <thead>
                  <tr>
                    {s.columns.map((c) => (
                      <th key={c.key} className={c.format && c.format !== "text" && c.format !== "date" && c.format !== "datetime" ? "r" : undefined}>
                        {c.label}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {s.rows.slice(0, ROW_LIMIT).map((r, i) => (
                    <tr key={i}>
                      {s.columns.map((c) => {
                        const numeric = c.format && c.format !== "text" && c.format !== "date" && c.format !== "datetime";
                        return (
                          <td key={c.key} className={numeric ? "r num" : "text-[12.5px]"}>
                            {formatValue(r[c.key], c.format)}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      ))}

      {doc.notes.length > 0 && (
        <Card>
          <CardHeader title="Notes" />
          <CardBody>
            <ul className="list-disc space-y-1.5 pl-5 text-[12.5px] text-graphite">
              {doc.notes.map((n, i) => (
                <li key={i}>{n}</li>
              ))}
            </ul>
          </CardBody>
        </Card>
      )}
    </div>
  );
}
