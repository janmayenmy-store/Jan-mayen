/**
 * Read models and small edits behind the Social Media Analytics screens.
 *
 * Metrics are stored as Buffer (or a CSV export) reported them; a metric a network does not report stays
 * empty rather than zero. Sales are never derived from engagement: the post page shows sales of products
 * linked to a post before and after it as a plain comparison, labelled as such.
 */
import { eq, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { BUSINESS_TZ, addDays, localDate, periodBounds, type Period } from "@/lib/dates";
import { likeTerm } from "@/lib/page";

export class SocialError extends DomainError {}

async function rows<T = Record<string, unknown>>(q: SQL): Promise<T[]> {
  return (await db().execute(q)).rows as T[];
}
const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));

const ENGAGEMENTS = sql`(COALESCE(sp.reactions,0) + COALESCE(sp.likes,0) + COALESCE(sp.comments,0) + COALESCE(sp.shares,0) + COALESCE(sp.reposts,0) + COALESCE(sp.saves,0))`;
const WHEN = sql`COALESCE(sp.sent_at, sp.due_at)`;

export const SERVICE_LABEL: Record<string, string> = {
  instagram: "Instagram",
  facebook: "Facebook",
  tiktok: "TikTok",
  threads: "Threads",
  pinterest: "Pinterest",
  youtube: "YouTube",
  linkedin: "LinkedIn",
  twitter: "X",
  x: "X",
  mastodon: "Mastodon",
  bluesky: "Bluesky",
  googlebusiness: "Google Business",
  other: "Other",
};
export const serviceLabel = (s: string) => SERVICE_LABEL[s] ?? s.charAt(0).toUpperCase() + s.slice(1);

export async function channelOptions() {
  const data = await rows<{ id: string; service: string; name: string; is_disconnected: boolean; buffer_id: string | null }>(sql`
    SELECT id, service, COALESCE(display_name, name) AS name, is_disconnected, buffer_id FROM social_channels ORDER BY service, name
  `);
  return data.map((c) => ({ value: c.id, label: `${serviceLabel(c.service)} · ${c.name}${c.is_disconnected ? " (disconnected)" : ""}${c.buffer_id ? "" : " (CSV)"}`, service: c.service }));
}

export type PostFilter = { from?: string; to?: string; channel?: string; campaign?: string; source?: string; q?: string; sort?: string; page?: number; pageSize?: number };

const SORTS: Record<string, SQL> = {
  recent: sql`${WHEN} DESC NULLS LAST`,
  engagements: sql`${ENGAGEMENTS} DESC, ${WHEN} DESC`,
  reach: sql`sp.reach DESC NULLS LAST, ${WHEN} DESC`,
  views: sql`sp.views DESC NULLS LAST, ${WHEN} DESC`,
  rate: sql`sp.engagement_rate DESC NULLS LAST, ${WHEN} DESC`,
};

export async function listPosts(f: PostFilter) {
  const pageSize = f.pageSize ?? 40;
  const page = Math.max(1, f.page ?? 1);
  const conds: SQL[] = [sql`sp.status = 'sent'`];
  if (f.from && f.to) {
    const { from, to } = periodBounds({ start: f.from, end: f.to });
    conds.push(sql`${WHEN} >= ${from} AND ${WHEN} < ${to}`);
  }
  if (f.channel) conds.push(sql`sp.channel_id = ${f.channel}`);
  if (f.campaign === "none") conds.push(sql`sp.campaign_id IS NULL`);
  else if (f.campaign) conds.push(sql`sp.campaign_id = ${f.campaign}`);
  if (f.source === "buffer" || f.source === "csv") conds.push(sql`sp.source = ${f.source}`);
  if (f.q?.trim()) {
    const t = likeTerm(f.q.trim());
    conds.push(sql`(sp.text ILIKE ${t} OR sp.external_link ILIKE ${t} OR array_to_string(sp.tag_names, ' ') ILIKE ${t})`);
  }
  const data = await rows(sql`
    SELECT sp.id, sp.text, sp.external_link, ${WHEN} AS sent_at, sp.source, c.service, COALESCE(c.display_name, c.name) AS channel,
           COALESCE(sp.post_type, sp.media_type) AS format, sp.reach, sp.impressions, sp.views, sp.clicks, sp.engagement_rate,
           ${ENGAGEMENTS} AS engagements, sp.metrics_updated_at, sp.tag_names,
           cp.id AS campaign_id, cp.code AS campaign_code, cp.name AS campaign_name,
           (SELECT COUNT(*)::int FROM social_post_products spp WHERE spp.post_id = sp.id) AS products,
           COUNT(*) OVER() AS total_count
    FROM social_posts sp
    JOIN social_channels c ON c.id = sp.channel_id
    LEFT JOIN campaigns cp ON cp.id = sp.campaign_id
    WHERE ${sql.join(conds, sql` AND `)}
    ORDER BY ${SORTS[f.sort ?? "recent"] ?? SORTS.recent}
    LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}
  `);
  return {
    page,
    pageSize,
    total: data.length ? Number(data[0].total_count) : 0,
    rows: data.map((r) => ({
      id: r.id as string,
      text: (r.text as string | null) ?? null,
      link: (r.external_link as string | null) ?? null,
      sentAt: (r.sent_at as string | null) ?? null,
      source: r.source as string,
      service: r.service as string,
      channel: r.channel as string,
      format: (r.format as string | null) ?? null,
      reach: num(r.reach),
      impressions: num(r.impressions),
      views: num(r.views),
      clicks: num(r.clicks),
      engagementRate: r.engagement_rate === null ? null : Number(r.engagement_rate) / 100,
      engagements: Number(r.engagements),
      metricsUpdatedAt: (r.metrics_updated_at as string | null) ?? null,
      tags: (r.tag_names as string[] | null) ?? [],
      campaignId: (r.campaign_id as string | null) ?? null,
      campaign: r.campaign_id ? `${r.campaign_name} (${r.campaign_code})` : null,
      products: Number(r.products),
    })),
  };
}

export async function postDetail(id: string) {
  const [p] = await rows(sql`
    SELECT sp.*, ${WHEN} AS when_at, ${ENGAGEMENTS} AS engagements_total, c.service, COALESCE(c.display_name, c.name) AS channel, c.buffer_id AS channel_buffer_id,
           cp.code AS campaign_code, cp.name AS campaign_name
    FROM social_posts sp JOIN social_channels c ON c.id = sp.channel_id LEFT JOIN campaigns cp ON cp.id = sp.campaign_id
    WHERE sp.id = ${id}
  `);
  if (!p) return null;
  const [products, snapshots] = await Promise.all([
    rows(sql`
      SELECT pr.id, pr.title, pr.handle, spp.matched_by FROM social_post_products spp JOIN products pr ON pr.id = spp.product_id
      WHERE spp.post_id = ${id} ORDER BY pr.title
    `),
    rows(sql`SELECT to_char(captured_on, 'YYYY-MM-DD') AS d, metrics FROM social_metric_snapshots WHERE post_id = ${id} ORDER BY captured_on`),
  ]);
  return {
    id: p.id as string,
    text: (p.text as string | null) ?? null,
    link: (p.external_link as string | null) ?? null,
    status: p.status as string,
    source: p.source as string,
    sentAt: (p.when_at as string | null) ?? null,
    service: p.service as string,
    channel: p.channel as string,
    format: (p.post_type as string | null) ?? (p.media_type as string | null) ?? null,
    mediaType: (p.media_type as string | null) ?? null,
    via: (p.via as string | null) ?? null,
    tags: (p.tag_names as string[] | null) ?? [],
    campaignId: (p.campaign_id as string | null) ?? null,
    campaign: p.campaign_id ? `${p.campaign_name} (${p.campaign_code})` : null,
    metrics: {
      reactions: num(p.reactions),
      likes: num(p.likes),
      comments: num(p.comments),
      shares: num(p.shares),
      reposts: num(p.reposts),
      saves: num(p.saves),
      reach: num(p.reach),
      impressions: num(p.impressions),
      views: num(p.views),
      clicks: num(p.clicks),
      follows: num(p.follows),
    },
    engagements: Number(p.engagements_total),
    engagementRate: p.engagement_rate === null ? null : Number(p.engagement_rate) / 100,
    rawMetrics: (p.metrics as { type: string; value: number; unit?: string }[] | null) ?? [],
    metricsUpdatedAt: (p.metrics_updated_at as string | null) ?? null,
    syncedAt: (p.synced_at as string | null) ?? null,
    products: products.map((r) => ({ id: r.id as string, title: r.title as string, handle: r.handle as string | null, matchedBy: r.matched_by as string })),
    snapshots: snapshots.map((s) => ({ date: s.d as string, metrics: s.metrics as Record<string, number> })),
  };
}

/**
 * Units and sales of the post's linked products in the N days before and after the post, from all orders.
 * A side-by-side comparison only: other promotions, stock and seasonality also move these numbers.
 */
export async function linkedProductWindow(postId: string, sentAt: string | null, days = 7) {
  if (!sentAt) return null;
  const day = localDate(new Date(sentAt));
  const before = periodBounds({ start: addDays(day, -days), end: addDays(day, -1) });
  const after = periodBounds({ start: day, end: addDays(day, days - 1) });
  const data = await rows(sql`
    SELECT pr.id, pr.title,
           COALESCE(SUM(ol.quantity) FILTER (WHERE o.processed_at >= ${before.from} AND o.processed_at < ${before.to}), 0)::int AS units_before,
           COALESCE(SUM(ol.quantity) FILTER (WHERE o.processed_at >= ${after.from} AND o.processed_at < ${after.to}), 0)::int AS units_after,
           COALESCE(SUM(ol.gross_amount - ol.discount_amount) FILTER (WHERE o.processed_at >= ${before.from} AND o.processed_at < ${before.to}), 0) AS sales_before,
           COALESCE(SUM(ol.gross_amount - ol.discount_amount) FILTER (WHERE o.processed_at >= ${after.from} AND o.processed_at < ${after.to}), 0) AS sales_after
    FROM social_post_products spp
    JOIN products pr ON pr.id = spp.product_id
    LEFT JOIN order_lines ol ON ol.product_id = pr.id
    LEFT JOIN orders o ON o.id = ol.order_id AND NOT o.is_excluded
    WHERE spp.post_id = ${postId}
    GROUP BY pr.id ORDER BY pr.title
  `);
  const complete = addDays(day, days - 1) < localDate();
  return {
    days,
    postDay: day,
    complete,
    rows: data.map((r) => ({
      id: r.id as string,
      title: r.title as string,
      unitsBefore: Number(r.units_before),
      unitsAfter: Number(r.units_after),
      salesBefore: Number(r.sales_before),
      salesAfter: Number(r.sales_after),
    })),
  };
}

/** Replaces the post's product links. Links found from the post's link stay marked as such; new ones are manual. */
export async function setPostProducts(userId: string, postId: string, productIds: string[]) {
  const [p] = await db().select({ id: schema.socialPosts.id }).from(schema.socialPosts).where(eq(schema.socialPosts.id, postId));
  if (!p) throw new SocialError("Post not found");
  const ids = [...new Set(productIds)];
  await db().transaction(async (tx) => {
    const existing = await tx.select().from(schema.socialPostProducts).where(eq(schema.socialPostProducts.postId, postId));
    const keep = new Map(existing.map((e) => [e.productId, e.matchedBy]));
    await tx.delete(schema.socialPostProducts).where(eq(schema.socialPostProducts.postId, postId));
    if (ids.length) await tx.insert(schema.socialPostProducts).values(ids.map((productId) => ({ postId, productId, matchedBy: keep.get(productId) ?? ("manual" as const) })));
  });
  await audit({ userId, action: "social.post.products", entityType: "social_post", entityId: postId, summary: `${ids.length} product(s)` });
  return { message: `${ids.length} product(s) linked.` };
}

/** Latest snapshot per channel plus the one before it, for the followers screen. */
export async function followerTable() {
  const data = await rows(sql`
    SELECT c.id, c.service, COALESCE(c.display_name, c.name) AS channel, c.buffer_id,
           l.snapshot_date AS last_date, l.followers AS last_followers, l.source AS last_source,
           pv.snapshot_date AS prev_date, pv.followers AS prev_followers,
           (SELECT COUNT(*)::int FROM social_follower_snapshots f WHERE f.channel_id = c.id) AS snapshots
    FROM social_channels c
    LEFT JOIN LATERAL (SELECT * FROM social_follower_snapshots f WHERE f.channel_id = c.id ORDER BY snapshot_date DESC LIMIT 1) l ON TRUE
    LEFT JOIN LATERAL (SELECT * FROM social_follower_snapshots f WHERE f.channel_id = c.id AND f.snapshot_date < l.snapshot_date ORDER BY snapshot_date DESC LIMIT 1) pv ON TRUE
    ORDER BY c.service, channel
  `);
  return data.map((r) => ({
    id: r.id as string,
    service: r.service as string,
    channel: r.channel as string,
    fromBuffer: Boolean(r.buffer_id),
    lastDate: (r.last_date as string | null) ?? null,
    followers: num(r.last_followers),
    source: (r.last_source as string | null) ?? null,
    prevDate: (r.prev_date as string | null) ?? null,
    prevFollowers: num(r.prev_followers),
    snapshots: Number(r.snapshots),
  }));
}

export async function recentFollowerSnapshots(limit = 30) {
  const data = await rows(sql`
    SELECT f.channel_id, f.snapshot_date, f.followers, f.source, f.created_at, c.service, COALESCE(c.display_name, c.name) AS channel, u.name AS user_name
    FROM social_follower_snapshots f JOIN social_channels c ON c.id = f.channel_id LEFT JOIN users u ON u.id = f.created_by
    ORDER BY f.created_at DESC LIMIT ${limit}
  `);
  return data.map((r) => ({
    channelId: r.channel_id as string,
    date: r.snapshot_date as string,
    followers: Number(r.followers),
    source: r.source as string,
    service: r.service as string,
    channel: r.channel as string,
    user: (r.user_name as string | null) ?? null,
  }));
}

/** Daily totals of posts and engagements for the period (two separate charts; never on one axis). */
export async function dailyActivity(p: Period) {
  const { from, to } = periodBounds(p);
  const data = await rows<{ d: string; posts: number; engagements: string; views: string | null }>(sql`
    SELECT to_char((${WHEN} AT TIME ZONE ${BUSINESS_TZ})::date, 'YYYY-MM-DD') AS d, COUNT(*)::int AS posts,
           SUM(${ENGAGEMENTS}) AS engagements, SUM(sp.views) AS views
    FROM social_posts sp WHERE sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to}
    GROUP BY 1 ORDER BY 1
  `);
  return data.map((r) => ({ date: r.d, posts: Number(r.posts), engagements: Number(r.engagements ?? 0), views: r.views === null ? null : Number(r.views) }));
}

export async function socialSyncState() {
  const data = await db().select().from(schema.syncState).where(eq(schema.syncState.provider, "buffer"));
  const posts = data.find((d) => d.resource === "posts");
  const channels = data.find((d) => d.resource === "channels");
  return {
    lastSuccessAt: posts?.lastSuccessAt ?? null,
    lastAttemptAt: posts?.lastAttemptAt ?? null,
    lastError: posts?.lastError ?? channels?.lastError ?? null,
  };
}

export async function socialDataCounts() {
  const [r] = await rows(sql`
    SELECT (SELECT COUNT(*)::int FROM social_channels) AS channels,
           (SELECT COUNT(*)::int FROM social_posts WHERE status = 'sent') AS posts,
           (SELECT COUNT(*)::int FROM social_posts WHERE status = 'sent' AND source = 'csv') AS csv_posts,
           (SELECT COUNT(*)::int FROM social_posts WHERE status = 'sent' AND metrics_updated_at IS NOT NULL) AS with_metrics,
           (SELECT COUNT(*)::int FROM social_follower_snapshots) AS follower_snapshots,
           (SELECT MAX(metrics_updated_at) FROM social_posts) AS metrics_updated_at
  `);
  return {
    channels: Number(r.channels),
    posts: Number(r.posts),
    csvPosts: Number(r.csv_posts),
    withMetrics: Number(r.with_metrics),
    followerSnapshots: Number(r.follower_snapshots),
    metricsUpdatedAt: (r.metrics_updated_at as string | null) ?? null,
  };
}

/** Mean of the per-post engagement rate (posts that report it) and how many posts that covers. */
export async function overallEngagementRate(p: Period) {
  const { from, to } = periodBounds(p);
  const [r] = await rows<{ er: string | null; n: number }>(sql`
    SELECT AVG(sp.engagement_rate) AS er, COUNT(sp.engagement_rate)::int AS n
    FROM social_posts sp WHERE sp.status = 'sent' AND ${WHEN} >= ${from} AND ${WHEN} < ${to}
  `);
  return { rate: r.er === null ? null : Number(r.er) / 100, posts: Number(r.n) };
}
