import Link from "next/link";
import { RefreshCw } from "lucide-react";
import { ColumnChart, Sparkline } from "@/components/charts/charts";
import { BarList, KpiCard } from "@/components/charts/kpi";
import { ActionButton } from "@/components/forms/action-button";
import { PeriodFilter } from "@/components/forms/filters";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { addDays, formatDateTime, formatPeriod, parsePeriod, previousPeriod } from "@/lib/dates";
import { credentialMetadata } from "@/lib/integrations/credentials";
import { formatMYR, formatNumber, formatPct } from "@/lib/money";
import { readParams, type SearchParams } from "@/lib/page";
import { socialReferredSales } from "@/lib/services/analytics/marketing";
import { bestPostingTimes, followerGrowth, socialSummary, topPosts } from "@/lib/services/analytics/social";
import { dailyActivity, overallEngagementRate, serviceLabel, socialDataCounts, socialSyncState } from "@/lib/services/social-queries";

export const metadata = { title: "Social Media Analytics" };

const n = (v: number | null) => (v === null ? "—" : formatNumber(v));

export default async function SocialPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("social.view");
  const params = await readParams(searchParams);
  const period = parsePeriod(params, "30d");
  const prev = previousPeriod(period);
  const [summary, summaryPrev, er, erPrev, times, top, followers, daily, counts, sync, creds, referred] = await Promise.all([
    socialSummary(period),
    socialSummary(prev),
    overallEngagementRate(period),
    overallEngagementRate(prev),
    bestPostingTimes(period),
    topPosts(period, 8),
    followerGrowth(period),
    dailyActivity(period),
    socialDataCounts(),
    socialSyncState(),
    credentialMetadata(),
    socialReferredSales(period),
  ]);
  const connected = Boolean(creds.buffer);
  const canSync = can(user.role, "sync.run");
  const canManage = can(user.role, "social.manage");
  const compareLabel = `vs ${formatPeriod(prev)}`;
  const reachReported = summary.channels.some((c) => c.reach !== null);
  const viewsReported = summary.channels.some((c) => c.views !== null);
  const days: { label: string; posts: number; engagements: number }[] = [];
  const byDay = new Map(daily.map((d) => [d.date, d]));
  for (let d = period.start; d <= period.end && days.length < 400; d = addDays(d, 1)) days.push({ label: d, posts: byDay.get(d)?.posts ?? 0, engagements: byDay.get(d)?.engagements ?? 0 });
  const activeChannels = summary.channels.filter((c) => c.posts > 0 || summaryPrev.channels.find((p) => p.id === c.id)?.posts);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <PeriodFilter basePath="/social" params={params} preset={period.preset} start={period.start} end={period.end} />
        <div className="flex flex-wrap items-center gap-3 text-[12px] text-mist">
          <span>
            {connected ? "Buffer connected" : "Buffer not connected"}
            {sync.lastSuccessAt ? ` · last sync ${formatDateTime(sync.lastSuccessAt)}` : connected ? " · not synced yet" : ""}
          </span>
          {connected && canSync && (
            <ActionButton url="/api/sync/buffer" body={{}} size="sm">
              <RefreshCw size={13} aria-hidden /> Sync now
            </ActionButton>
          )}
        </div>
      </div>

      {!connected && counts.posts === 0 && (
        <Notice tone="caution" title="Needs a Buffer API key or a CSV import">
          Post metrics are read from Buffer once an administrator adds a Buffer API key in Settings → Integrations (Buffer&apos;s API access depends on your Buffer plan). Without it, import post analytics and follower
          counts as CSV files from the{" "}
          <Link href="/social/import" className="font-semibold underline">
            Import
          </Link>{" "}
          tab. No figures are shown until real data arrives.
        </Notice>
      )}
      {sync.lastError && connected && (
        <Notice tone="negative" title="The last Buffer sync reported an error">
          {sync.lastError.slice(0, 300)}
        </Notice>
      )}

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        <KpiCard label="Posts published" value={formatNumber(summary.totals.posts)} current={summary.totals.posts} previous={summaryPrev.totals.posts} compareLabel={compareLabel} />
        <KpiCard
          label="Reach"
          value={reachReported ? formatNumber(summary.totals.reach) : "—"}
          current={reachReported ? summary.totals.reach : null}
          previous={summaryPrev.totals.reach || null}
          compareLabel={compareLabel}
          hint={reachReported ? "Sum per post; the same person can be counted twice" : "Not reported by your networks for this period"}
        />
        <KpiCard
          label="Views"
          value={viewsReported ? formatNumber(summary.totals.views) : "—"}
          current={viewsReported ? summary.totals.views : null}
          previous={summaryPrev.totals.views || null}
          compareLabel={compareLabel}
          hint={viewsReported ? "Video and post views as reported" : "Not reported for this period"}
        />
        <KpiCard label="Engagements" value={formatNumber(summary.totals.engagements)} current={summary.totals.engagements} previous={summaryPrev.totals.engagements} compareLabel={compareLabel} hint="Reactions, comments, shares, reposts and saves" />
        <KpiCard
          label="Avg. engagement rate"
          value={er.rate === null ? "—" : formatPct(er.rate)}
          current={er.rate}
          previous={erPrev.rate}
          compareLabel={compareLabel}
          hint={er.posts ? `Mean of ${er.posts} post${er.posts === 1 ? "" : "s"} reporting a rate` : "No post reported a rate"}
        />
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader title="Posts per day" description={formatPeriod(period)} />
          <CardBody>
            <ColumnChart data={days.map((d) => ({ label: d.label, value: d.posts }))} label="Posts" highlight={false} />
          </CardBody>
        </Card>
        <Card>
          <CardHeader title="Engagements per day" description="By the day each post was published" />
          <CardBody>
            <ColumnChart data={days.map((d) => ({ label: d.label, value: d.engagements }))} label="Engagements" />
          </CardBody>
        </Card>
      </div>

      <Card>
        <CardHeader title="By channel" description="Metrics as reported per network; empty means the network does not report it" />
        <CardBody className="p-0">
          {activeChannels.length === 0 ? (
            <EmptyState title="No posts in this period" description={counts.channels ? "Choose a longer period, or run a Buffer sync." : "Connect Buffer or import post analytics to see channels here."} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Channel</th>
                  <th className="r">Posts</th>
                  <th className="r">Reach</th>
                  <th className="r">Views</th>
                  <th className="r">Clicks</th>
                  <th className="r">Engagements</th>
                  <th className="r">Avg. eng. rate</th>
                  <th>Metrics</th>
                </tr>
              </thead>
              <tbody>
                {activeChannels.map((c) => (
                  <tr key={c.id}>
                    <td>
                      <Link href={`/social/posts?channel=${c.id}&${new URLSearchParams(Object.entries({ period: params.period, from: params.from, to: params.to }).filter(([, v]) => v) as [string, string][])}`} className="font-semibold hover:underline">
                        {c.name}
                      </Link>
                      <div className="text-[11.5px] text-mist">{serviceLabel(c.service)}</div>
                    </td>
                    <td className="r num">{formatNumber(c.posts)}</td>
                    <td className="r num">{n(c.reach)}</td>
                    <td className="r num">{n(c.views)}</td>
                    <td className="r num">{n(c.clicks)}</td>
                    <td className="r num">{formatNumber(c.engagements)}</td>
                    <td className="r num">{c.avgEngagementRate === null ? "—" : formatPct(c.avgEngagementRate)}</td>
                    <td className="text-[11.5px] text-mist">
                      {c.posts ? `${c.postsWithMetrics}/${c.posts} posts` : "—"}
                      {c.metricsUpdatedAt ? <div>as at {formatDateTime(c.metricsUpdatedAt)}</div> : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <div className="grid gap-6 xl:grid-cols-3">
        <Card>
          <CardHeader title="When posts do best" description="Ranked by average engagement rate; slots with fewer than 3 posts are left out" />
          <CardBody className="space-y-4 text-[12.5px]">
            {[
              { label: "Best day", value: times.bestDay ? times.bestDay.day : null, sub: times.bestDay },
              { label: "Best hour (MYT)", value: times.bestHour ? times.bestHour.label : null, sub: times.bestHour },
              { label: "Best format", value: times.bestFormat ? `${serviceLabel(times.bestFormat.service)} ${times.bestFormat.format}` : null, sub: times.bestFormat },
            ].map((b) => (
              <div key={b.label} className="flex items-baseline justify-between gap-3">
                <span className="text-mist">{b.label}</span>
                {b.value && b.sub ? (
                  <span className="text-right">
                    <span className="font-semibold text-ink">{b.value}</span>
                    <span className="block text-[11.5px] text-mist">
                      {b.sub.avgEngagementRate === null ? "—" : formatPct(b.sub.avgEngagementRate)} avg. rate · {b.sub.posts} posts
                    </span>
                  </span>
                ) : (
                  <span className="text-mist">Not enough posts</span>
                )}
              </div>
            ))}
            {times.days.length > 0 && (
              <div className="border-t border-line pt-3">
                <BarList
                  format={(v) => formatPct(v)}
                  items={times.days.map((d) => ({ label: d.day, value: d.avgEngagementRate ?? 0, sub: `${d.posts} post${d.posts === 1 ? "" : "s"}${d.lowSample ? " · low sample" : ""}` }))}
                />
              </div>
            )}
          </CardBody>
        </Card>

        <Card className="xl:col-span-2">
          <CardHeader title="Top posts" description="By engagements in the period" actions={<Link href="/social/posts?sort=engagements" className="text-[12px] font-medium text-graphite hover:text-ink">All posts →</Link>} />
          <CardBody className="p-0">
            {top.length === 0 ? (
              <EmptyState title="No posts in this period" />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Post</th>
                    <th className="r">Reach</th>
                    <th className="r">Views</th>
                    <th className="r">Engagements</th>
                    <th className="r">Rate</th>
                  </tr>
                </thead>
                <tbody>
                  {top.map((p) => (
                    <tr key={p.id}>
                      <td className="max-w-[380px]">
                        <Link href={`/social/posts/${p.id}`} className="line-clamp-2 text-[12.5px] font-medium hover:underline">
                          {p.text?.trim() || "(no text)"}
                        </Link>
                        <div className="text-[11.5px] text-mist">
                          {serviceLabel(p.service)} · {p.channel} · {p.sentAt ? formatDateTime(p.sentAt) : "—"}
                          {p.format ? ` · ${p.format}` : ""}
                          {p.campaignId ? " · in a campaign" : ""}
                        </div>
                      </td>
                      <td className="r num">{n(p.reach)}</td>
                      <td className="r num">{n(p.views)}</td>
                      <td className="r num">{formatNumber(p.engagements)}</td>
                      <td className="r num">{p.engagementRate === null ? "—" : formatPct(p.engagementRate)}</td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>
      </div>

      <div className="grid gap-6 xl:grid-cols-2">
        <Card>
          <CardHeader
            title="Followers"
            description="From counts entered or imported; the Buffer API does not provide follower numbers"
            actions={<Link href="/social/followers" className="text-[12px] font-medium text-graphite hover:text-ink">{canManage ? "Record counts →" : "Details →"}</Link>}
          />
          <CardBody className="p-0">
            {followers.length === 0 ? (
              <EmptyState title="No follower counts in this period" description="Enter each channel's follower count from time to time, or import a CSV, to track growth." />
            ) : (
              <Table>
                <thead>
                  <tr>
                    <th>Channel</th>
                    <th className="w-24" aria-label="Trend" />
                    <th className="r">Start</th>
                    <th className="r">Latest</th>
                    <th className="r">Change</th>
                  </tr>
                </thead>
                <tbody>
                  {followers.map((f) => (
                    <tr key={f.channelId}>
                      <td>
                        <span className="font-medium">{f.channel}</span>
                        <div className="text-[11.5px] text-mist">
                          {serviceLabel(f.service)} · {f.points.length} count{f.points.length === 1 ? "" : "s"}
                        </div>
                      </td>
                      <td>{f.points.length > 1 ? <Sparkline values={f.points.map((p) => p.followers)} /> : null}</td>
                      <td className="r num">{n(f.start)}</td>
                      <td className="r num">{n(f.end)}</td>
                      <td className="r num">
                        {f.change === null || f.points.length < 2 ? (
                          "—"
                        ) : (
                          <>
                            <span className={f.change >= 0 ? "text-positive" : "text-negative"}>
                              {f.change >= 0 ? "+" : ""}
                              {formatNumber(f.change)}
                            </span>
                            {f.growth !== null && <div className="text-[11.5px] text-mist">{formatPct(f.growth)}</div>}
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </Table>
            )}
          </CardBody>
        </Card>

        <Card>
          <CardHeader title="Orders that arrived from social links" description="Shopify orders whose UTM source or referrer names a social network" />
          <CardBody>
            <BarList
              format={formatMYR}
              emptyText="No orders in this period came through a tagged social link."
              items={referred.map((r) => ({ label: r.source, value: r.sales, sub: `${formatNumber(r.orders)} order${r.orders === 1 ? "" : "s"} · sales after discounts` }))}
            />
            <div className="mt-4 space-y-1 text-[11.5px] text-mist">
              <p>
                This shows where buyers came from, not that a post caused the purchase. Campaign sales, ROAS and CPA are on the{" "}
                <Link href="/marketing" className="underline">
                  Marketing
                </Link>{" "}
                page.
              </p>
              {counts.metricsUpdatedAt && <p>Buffer refreshes post metrics about once a day; latest metrics as at {formatDateTime(counts.metricsUpdatedAt)}.</p>}
            </div>
          </CardBody>
        </Card>
      </div>

      {counts.csvPosts > 0 && (
        <p className="text-[11.5px] text-mist">
          <Badge tone="neutral">CSV</Badge> {formatNumber(counts.csvPosts)} post{counts.csvPosts === 1 ? "" : "s"} came from CSV imports and are included above.
        </p>
      )}
    </div>
  );
}
