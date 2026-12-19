/**
 * Social media analytics from Buffer post metrics (and CSV imports).
 *
 * - Engagements = reactions + likes + comments + shares + reposts + saves (whatever the network reports;
 *   a metric a network does not report is treated as missing, not zero).
 * - Average engagement rate = mean of Buffer's per-post engagement rate (posts that report it).
 * - Best day/hour use the post's sent time in the business timezone and rank by average engagement
 *   rate, then engagements. With fewer than 3 posts in a slot the result is marked as low sample.
 * - None of these figures are sales. Sales linked to social activity are shown separately, only for
 *   orders carrying a matching UTM campaign or discount code (services/analytics/marketing.ts).
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { BUSINESS_TZ, periodBounds, type Period } from "@/lib/dates";

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db().execute(q)).rows as T[];
}
const n = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const ENGAGEMENTS = sql`(COALESCE(sp.reactions,0) + COALESCE(sp.likes,0) + COALESCE(sp.comments,0) + COALESCE(sp.shares,0) + COALESCE(sp.reposts,0) + COALESCE(sp.saves,0))`;
const WHEN = sql`COALESCE(sp.sent_at, sp.due_at)`;

export async function socialSummary(p: Period) {
  const { from, to } = periodBounds(p);
  const byChannel = await rows<Record<string, string | null>>(sql`
    SELECT c.id, c.service, c.name, c.display_name,
           COUNT(sp.id)::int AS posts,
           SUM(sp.reach) AS reach, SUM(sp.impressions) AS impressions, SUM(sp.views) AS views, SUM(sp.clicks) AS clicks,
           SUM(${ENGAGEMENTS}) AS engagements, AVG(sp.engagement_rate) AS avg_er,
           COUNT(sp.id) FILTER (WHERE sp.metrics_updated_at IS NOT NULL)::int AS posts_with_metrics,
           MAX(sp.metrics_updated_at) AS metrics_updated_at
    FROM social_channels c
    LEFT JOIN social_posts sp ON sp.channel_id = c.id AND sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to}
    GROUP BY c.id ORDER BY c.service, c.name
  `);
  const channels = byChannel.map((c) => ({
    id: c.id as string,
    service: c.service as string,
    name: (c.display_name || c.name) as string,
    posts: Number(c.posts),
    reach: n(c.reach),
    impressions: n(c.impressions),
    views: n(c.views),
    clicks: n(c.clicks),
    engagements: n(c.engagements) ?? 0,
    avgEngagementRate: c.avg_er === null ? null : Number(c.avg_er) / 100,
    postsWithMetrics: Number(c.posts_with_metrics),
    metricsUpdatedAt: c.metrics_updated_at,
  }));
  const totals = channels.reduce(
    (a, c) => ({
      posts: a.posts + c.posts,
      reach: a.reach + (c.reach ?? 0),
      views: a.views + (c.views ?? 0),
      engagements: a.engagements + c.engagements,
    }),
    { posts: 0, reach: 0, views: 0, engagements: 0 },
  );
  return { channels, totals };
}

export async function bestPostingTimes(p: Period) {
  const { from, to } = periodBounds(p);
  const tz = BUSINESS_TZ;
  const byDay = await rows<Record<string, string>>(sql`
    SELECT EXTRACT(ISODOW FROM ${WHEN} AT TIME ZONE ${tz})::int AS dow, COUNT(*)::int AS posts,
           AVG(sp.engagement_rate) AS avg_er, AVG(${ENGAGEMENTS}) AS avg_eng
    FROM social_posts sp WHERE sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to} AND sp.metrics_updated_at IS NOT NULL
    GROUP BY 1 ORDER BY 1
  `);
  const byHour = await rows<Record<string, string>>(sql`
    SELECT EXTRACT(HOUR FROM ${WHEN} AT TIME ZONE ${tz})::int AS hour, COUNT(*)::int AS posts,
           AVG(sp.engagement_rate) AS avg_er, AVG(${ENGAGEMENTS}) AS avg_eng
    FROM social_posts sp WHERE sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to} AND sp.metrics_updated_at IS NOT NULL
    GROUP BY 1 ORDER BY 1
  `);
  const byFormat = await rows<Record<string, string>>(sql`
    SELECT c.service, COALESCE(sp.post_type, sp.media_type, 'post') AS format, COUNT(*)::int AS posts,
           AVG(sp.engagement_rate) AS avg_er, AVG(${ENGAGEMENTS}) AS avg_eng, AVG(sp.reach) AS avg_reach, AVG(sp.views) AS avg_views
    FROM social_posts sp JOIN social_channels c ON c.id = sp.channel_id
    WHERE sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to} AND sp.metrics_updated_at IS NOT NULL
    GROUP BY 1, 2 ORDER BY AVG(sp.engagement_rate) DESC NULLS LAST
  `);
  const DAYS = ["", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday", "Sunday"];
  const map = (r: Record<string, string>) => ({ posts: Number(r.posts), avgEngagementRate: r.avg_er === null ? null : Number(r.avg_er) / 100, avgEngagements: Number(r.avg_eng ?? 0), lowSample: Number(r.posts) < 3 });
  const rank = <T extends { avgEngagementRate: number | null; avgEngagements: number; lowSample: boolean }>(xs: T[]) =>
    [...xs].filter((x) => !x.lowSample).sort((a, b) => (b.avgEngagementRate ?? -1) - (a.avgEngagementRate ?? -1) || b.avgEngagements - a.avgEngagements)[0] ?? null;
  const days = byDay.map((r) => ({ day: DAYS[Number(r.dow)], ...map(r) }));
  const hours = byHour.map((r) => ({ hour: Number(r.hour), label: `${String(r.hour).padStart(2, "0")}:00`, ...map(r) }));
  const formats = byFormat.map((r) => ({ service: r.service, format: r.format, ...map(r), avgReach: n(r.avg_reach), avgViews: n(r.avg_views) }));
  return { days, hours, formats, bestDay: rank(days), bestHour: rank(hours), bestFormat: rank(formats) };
}

export async function topPosts(p: Period, limit = 10) {
  const { from, to } = periodBounds(p);
  const data = await rows<Record<string, string | null>>(sql`
    SELECT sp.id, sp.text, sp.external_link, ${WHEN} AS sent_at, c.service, COALESCE(c.display_name, c.name) AS channel,
           COALESCE(sp.post_type, sp.media_type) AS format, sp.reach, sp.views, sp.engagement_rate, ${ENGAGEMENTS} AS engagements, sp.campaign_id
    FROM social_posts sp JOIN social_channels c ON c.id = sp.channel_id
    WHERE sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to}
    ORDER BY ${ENGAGEMENTS} DESC, sp.views DESC NULLS LAST
    LIMIT ${limit}
  `);
  return data.map((d) => ({
    id: d.id as string,
    text: d.text,
    link: d.external_link,
    sentAt: d.sent_at,
    service: d.service as string,
    channel: d.channel as string,
    format: d.format,
    reach: n(d.reach),
    views: n(d.views),
    engagementRate: d.engagement_rate === null ? null : Number(d.engagement_rate) / 100,
    engagements: Number(d.engagements),
    campaignId: d.campaign_id,
  }));
}

/** Follower history from manual/CSV snapshots (the Buffer API does not provide follower counts). */
export async function followerGrowth(p: Period) {
  const data = await rows<Record<string, string>>(sql`
    SELECT c.id AS channel_id, c.service, COALESCE(c.display_name, c.name) AS channel, f.snapshot_date, f.followers
    FROM social_follower_snapshots f JOIN social_channels c ON c.id = f.channel_id
    WHERE f.snapshot_date BETWEEN ${p.start} AND ${p.end}
    ORDER BY c.service, f.snapshot_date
  `);
  const byChannel = new Map<string, { channelId: string; service: string; channel: string; points: { date: string; followers: number }[] }>();
  for (const d of data) {
    const e = byChannel.get(d.channel_id) ?? { channelId: d.channel_id, service: d.service, channel: d.channel, points: [] };
    e.points.push({ date: d.snapshot_date, followers: Number(d.followers) });
    byChannel.set(d.channel_id, e);
  }
  return [...byChannel.values()].map((c) => {
    const first = c.points[0]?.followers ?? null;
    const last = c.points[c.points.length - 1]?.followers ?? null;
    return { ...c, start: first, end: last, change: first !== null && last !== null ? last - first : null, growth: first ? (last! - first) / first : null };
  });
}
