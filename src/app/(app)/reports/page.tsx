import Link from "next/link";
import { SelectFilter } from "@/components/forms/filters";
import { ReportBuilder } from "@/components/reports/report-builder";
import { Badge, Card, CardBody, CardHeader, EmptyState, Pagination, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime, formatPeriod } from "@/lib/dates";
import { emailConfigured } from "@/lib/email";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { listReportRuns } from "@/lib/services/reports/history";
import { defaultPeriod } from "@/lib/services/reports/scheduled";

export const metadata = { title: "Reports" };

const TYPE_LABEL: Record<string, string> = { daily: "Daily", weekly: "Weekly", monthly: "Monthly", custom: "Custom" };
const STATUS_TONE = { ready: "positive", generating: "info", failed: "negative" } as const;

export default async function ReportsPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("reports.view");
  const params = await readParams(searchParams);
  const [runs, smtp, settings] = await Promise.all([listReportRuns({ type: params.type, page: pageNumber(params) }), emailConfigured(), getSettings("reports")]);
  const canSave = can(user.role, "reports.generate");
  const fin = can(user.role, "reports.financial");
  const canEmail = smtp && settings.recipients.length > 0;
  const emailNote = !smtp ? "email is not set up (SMTP in Settings → Integrations)" : settings.recipients.length ? `${settings.recipients.length} recipient${settings.recipients.length === 1 ? "" : "s"}` : "no recipients set (Schedule & email)";

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader
          title="Create a report"
          description={
            fin
              ? "Sales, products, sizes, colours, channels, states, stock, customers, campaigns and social, plus management profit and loss."
              : "Sales, products, sizes, colours, channels, states, stock, customers, campaigns and social. Profit figures are left out for your role."
          }
        />
        <CardBody>
          <ReportBuilder defaults={{ daily: defaultPeriod("daily"), weekly: defaultPeriod("weekly"), monthly: defaultPeriod("monthly") }} canSave={canSave} canEmail={canEmail} emailNote={emailNote} />
        </CardBody>
      </Card>

      <Card>
        <CardHeader
          title="Report history"
          description="Saved and scheduled reports"
          actions={<SelectFilter basePath="/reports" params={params} name="type" label="Type" emptyLabel="All types" options={Object.entries(TYPE_LABEL).map(([value, label]) => ({ value, label }))} />}
        />
        <CardBody className="p-0">
          {runs.rows.length === 0 ? (
            <EmptyState title="No saved reports yet" description="Scheduled reports appear here once the background worker has run them; reports you generate and save appear here too." />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Report</th>
                  <th>Status</th>
                  <th>Generated</th>
                  <th>Emailed</th>
                  <th className="r">Download</th>
                </tr>
              </thead>
              <tbody>
                {runs.rows.map((r) => (
                  <tr key={r.id}>
                    <td>
                      {r.status === "ready" ? (
                        <Link href={`/reports/${r.id}`} className="font-semibold hover:underline">
                          {TYPE_LABEL[r.type]} report
                        </Link>
                      ) : (
                        <span className="font-semibold">{TYPE_LABEL[r.type]} report</span>
                      )}
                      <div className="text-[11.5px] text-mist">{formatPeriod({ start: r.start, end: r.end })}</div>
                    </td>
                    <td>
                      <Badge tone={STATUS_TONE[r.status]}>{r.status === "ready" ? "Ready" : r.status === "failed" ? "Failed" : "Generating"}</Badge>
                      {r.error && <div className="mt-1 max-w-[280px] text-[11px] text-negative">{r.error.slice(0, 160)}</div>}
                    </td>
                    <td className="text-[12.5px]">
                      {formatDateTime(r.createdAt)}
                      <div className="text-[11.5px] text-mist">{r.user ?? "Scheduled"}</div>
                    </td>
                    <td className="text-[12px] text-graphite">{r.emailedTo?.length ? `${r.emailedTo.length} recipient${r.emailedTo.length === 1 ? "" : "s"}` : "—"}</td>
                    <td className="r whitespace-nowrap text-[12px]">
                      {r.status === "ready" ? (
                        <span className="inline-flex gap-3">
                          <a href={`/api/reports/runs/${r.id}/download?format=pdf`} className="font-medium text-graphite hover:text-ink">
                            PDF
                          </a>
                          <a href={`/api/reports/runs/${r.id}/download?format=xlsx`} className="font-medium text-graphite hover:text-ink">
                            Excel
                          </a>
                        </span>
                      ) : (
                        "—"
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
      <Pagination base="/reports" params={params} page={runs.page} pageSize={runs.pageSize} total={runs.total} />
    </div>
  );
}
