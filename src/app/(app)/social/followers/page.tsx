import { EntityForm } from "@/components/forms/entity-form";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { formatDate, localDate } from "@/lib/dates";
import { formatNumber, formatPct } from "@/lib/money";
import { channelOptions, followerTable, recentFollowerSnapshots, serviceLabel } from "@/lib/services/social-queries";

export const metadata = { title: "Followers" };

export default async function FollowersPage() {
  const user = await requireUser("social.view");
  const manage = can(user.role, "social.manage");
  const [table, recent, channels] = await Promise.all([followerTable(), recentFollowerSnapshots(25), channelOptions()]);

  return (
    <div className="space-y-6">
      <Notice title="Follower counts are entered, not synced">
        The Buffer API does not provide follower numbers, so the ERP keeps the counts you record: type them in from each network&apos;s profile page, or import a CSV on the Import tab. Growth is
        worked out between recorded dates only; nothing is estimated in between.
      </Notice>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card className="xl:col-span-2">
          <CardHeader title="Latest counts by channel" />
          <CardBody className="p-0">
            {table.length === 0 ? (
              <EmptyState title="No channels yet" description="Channels appear after a Buffer sync, or when a CSV import names them." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Channel</th>
                    <th className="r">Followers</th>
                    <th>As at</th>
                    <th className="r">Change since previous count</th>
                    <th className="r">Counts</th>
                  </tr>
                </thead>
                <tbody>
                  {table.map((c) => {
                    const change = c.followers !== null && c.prevFollowers !== null ? c.followers - c.prevFollowers : null;
                    return (
                      <tr key={c.id}>
                        <td>
                          <span className="font-medium">{c.channel}</span>
                          <div className="text-[11.5px] text-mist">
                            {serviceLabel(c.service)}
                            {c.fromBuffer ? "" : " · added by CSV"}
                          </div>
                        </td>
                        <td className="r num">{c.followers === null ? "—" : formatNumber(c.followers)}</td>
                        <td className="text-[12.5px]">
                          {c.lastDate ? formatDate(c.lastDate) : <span className="text-mist">No count yet</span>}
                          {c.source && (
                            <Badge tone="neutral" className="ml-2">
                              {c.source === "csv" ? "CSV" : "entered"}
                            </Badge>
                          )}
                        </td>
                        <td className="r num">
                          {change === null ? (
                            "—"
                          ) : (
                            <>
                              <span className={change >= 0 ? "text-positive" : "text-negative"}>
                                {change >= 0 ? "+" : ""}
                                {formatNumber(change)}
                              </span>
                              <div className="text-[11.5px] text-mist">
                                since {formatDate(c.prevDate)}
                                {c.prevFollowers ? ` · ${formatPct(change / c.prevFollowers)}` : ""}
                              </div>
                            </>
                          )}
                        </td>
                        <td className="r num">{c.snapshots}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Record a count" description={manage ? "Recording the same channel and date again replaces the earlier count" : "Marketing can record counts"} />
          <CardBody>
            {manage ? (
              channels.length ? (
                <EntityForm
                  url="/api/social/followers"
                  columns={1}
                  submitLabel="Save count"
                  initial={{ date: localDate() }}
                  fields={[
                    { name: "channelId", label: "Channel", type: "select", required: true, options: channels },
                    { name: "date", label: "Date", type: "date", required: true },
                    { name: "followers", label: "Followers", type: "number", required: true, min: 0, step: "1" },
                  ]}
                />
              ) : (
                <p className="text-[12.5px] text-mist">Sync Buffer or import a CSV first so there is a channel to record against.</p>
              )
            ) : (
              <p className="text-[12.5px] text-mist">You can view counts. Recording them needs the social media management permission.</p>
            )}
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="Recently recorded" />
        <CardBody className="p-0">
          {recent.length === 0 ? (
            <EmptyState title="Nothing recorded yet" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Channel</th>
                  <th>Date</th>
                  <th className="r">Followers</th>
                  <th>Source</th>
                  <th>By</th>
                </tr>
              </thead>
              <tbody>
                {recent.map((r) => (
                  <tr key={`${r.channelId}-${r.date}`}>
                    <td>
                      {r.channel} <span className="text-[11.5px] text-mist">· {serviceLabel(r.service)}</span>
                    </td>
                    <td>{formatDate(r.date)}</td>
                    <td className="r num">{formatNumber(r.followers)}</td>
                    <td className="text-[12px] text-graphite">{r.source === "csv" ? "CSV import" : "Entered"}</td>
                    <td className="text-[12px] text-graphite">{r.user ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>
    </div>
  );
}
