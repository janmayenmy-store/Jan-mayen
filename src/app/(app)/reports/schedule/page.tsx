import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, DefinitionList, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDateTime, formatPeriod } from "@/lib/dates";
import { emailConfigured } from "@/lib/email";
import { workerAlive } from "@/lib/jobs/dispatch";
import { getSettings } from "@/lib/settings";
import { latestRunsByType } from "@/lib/services/reports/history";
import { defaultPeriod } from "@/lib/services/reports/scheduled";

export const metadata = { title: "Report schedule" };

const SCHEDULE = [
  { type: "daily", label: "Daily report", when: "Every day at 07:00", covers: "Yesterday", key: "dailyEnabled" },
  { type: "weekly", label: "Weekly report", when: "Mondays at 07:30", covers: "Last Monday to Sunday", key: "weeklyEnabled" },
  { type: "monthly", label: "Monthly report", when: "1st of the month at 08:00", covers: "The previous calendar month", key: "monthlyEnabled" },
] as const;

export default async function ReportSchedulePage() {
  const user = await requireUser("reports.view");
  const [settings, smtp, worker, latest] = await Promise.all([getSettings("reports"), emailConfigured(), workerAlive(), latestRunsByType()]);
  const manage = can(user.role, "settings.manage");

  return (
    <div className="space-y-6">
      {!worker.alive && (
        <Notice tone="caution" title="Background worker not detected">
          Scheduled reports are produced by the worker process{worker.lastSeenAt ? ` (last seen ${formatDateTime(worker.lastSeenAt)})` : ""}. Until it runs, generate reports by hand on the Business reports tab.
        </Notice>
      )}
      {!smtp && (
        <Notice tone="caution" title="Email is not set up">
          Scheduled reports are still saved to the report history, but not emailed. An administrator can add SMTP settings in Settings → Integrations.
        </Notice>
      )}

      <Card>
        <CardHeader title="Automatic reports" description="Times are Malaysia time (MYT). Each report is saved to the history and, when email is set up, sent as PDF and Excel attachments." />
        <CardBody className="p-0">
          <Table>
            <thead>
              <tr>
                <th>Report</th>
                <th>Runs</th>
                <th>Covers</th>
                <th>Status</th>
                <th>Last saved</th>
              </tr>
            </thead>
            <tbody>
              {SCHEDULE.map((s) => {
                const run = latest[s.type];
                return (
                  <tr key={s.type}>
                    <td className="font-medium">{s.label}</td>
                    <td className="text-[12.5px]">{s.when}</td>
                    <td className="text-[12.5px]">
                      {s.covers}
                      <div className="text-[11.5px] text-mist">latest complete period: {formatPeriod(defaultPeriod(s.type))}</div>
                    </td>
                    <td>{settings[s.key] ? <Badge tone="positive">On</Badge> : <Badge tone="neutral">Off</Badge>}</td>
                    <td className="text-[12.5px]">
                      {run ? (
                        <>
                          {formatPeriod({ start: run.start, end: run.end })}
                          <div className="text-[11.5px] text-mist">
                            {formatDateTime(run.createdAt)} · {run.status}
                            {run.emailedTo?.length ? ` · emailed to ${run.emailedTo.length}` : ""}
                          </div>
                        </>
                      ) : (
                        <span className="text-mist">Never</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </Table>
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Settings" description={manage ? "Changes apply from the next scheduled run" : "Only an administrator can change these"} />
        <CardBody>
          {manage ? (
            <EntityForm
              url="/api/settings/reports"
              method="PUT"
              submitLabel="Save schedule"
              initial={settings}
              fields={[
                { name: "recipients", label: "Recipients", type: "tags", span: 2, placeholder: "owner@example.com, finance@example.com", hint: "Comma-separated email addresses. Reports include financial figures; send them only to people who should see them" },
                { name: "dailyEnabled", label: "Daily report", type: "checkbox" },
                { name: "weeklyEnabled", label: "Weekly report", type: "checkbox" },
                { name: "monthlyEnabled", label: "Monthly report", type: "checkbox" },
              ]}
            />
          ) : (
            <DefinitionList
              items={[
                { label: "Recipients", value: settings.recipients.length ? `${settings.recipients.length} address${settings.recipients.length === 1 ? "" : "es"}` : "None" },
                { label: "Email", value: smtp ? "Set up" : "Not set up" },
              ]}
            />
          )}
        </CardBody>
      </Card>
    </div>
  );
}
