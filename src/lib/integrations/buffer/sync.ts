/**
 * Buffer → ERP import: channels, sent posts and their per-post metrics.
 *
 * What Buffer exposes (and what it does not):
 * - Per-post metrics are refreshed by Buffer about once a day (metricsUpdatedAt). Each sync stores the
 *   latest values on the post and a dated snapshot, so growth over time is traceable.
 * - Follower counts are NOT exposed by the Buffer API. They come from manual entry or CSV import
 *   (social_follower_snapshots); the ERP never estimates them.
 * - Engagement, views and clicks are stored as engagement only. They are never treated as sales:
 *   sales attribution uses Shopify orders (UTM campaign / discount codes), see services/marketing.
 *
 * Rate limits are tight (≈150 requests / 15 min, 600 / day), so posts are read 100 per page, newest
 * first, and an incremental run stops once it passes the metric refresh window.
 */
import { eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { localDate } from "@/lib/dates";
import { saveCredentials, getCredentials } from "@/lib/integrations/credentials";
import { SyncRun, withSyncLock, type Trigger } from "@/lib/sync/runs";
import { BufferError, CHANNELS_QUERY, POSTS_QUERY, ACCOUNT_QUERY, requireBufferClient, type BufferClient } from "./client";

/** Buffer keeps refreshing metrics for recent posts; older posts are only re-read on a full sync. */
const METRIC_WINDOW_DAYS = 35;
const PAGE_SIZE = 100;

export type BChannel = {
  id: string;
  name: string;
  displayName: string | null;
  service: string;
  type: string | null;
  avatar: string | null;
  timezone: string | null;
  isDisconnected: boolean;
  isLocked: boolean;
  organizationId: string;
};

export type BMetric = { type: string; name?: string | null; value: number | null; unit?: string | null };

export type BPost = {
  id: string;
  status: string;
  text: string | null;
  via: string | null;
  channelId: string;
  channelService: string;
  dueAt: string | null;
  sentAt: string | null;
  createdAt: string | null;
  updatedAt?: string | null;
  externalLink: string | null;
  schedulingType?: string | null;
  tags: { id: string; name: string }[] | null;
  assets: { type: string | null; mimeType: string | null }[] | null;
  metadata: ({ __typename: string } & Record<string, string | null | undefined>) | null;
  metrics: BMetric[] | null;
  metricsUpdatedAt: string | null;
};

type PostsPage = { posts: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; edges: { node: BPost }[] } };

/* ───────────────────────────── Pure mapping ───────────────────────────── */

/** Buffer metric type → ERP column. Anything else is kept in the raw metrics JSON only. */
const METRIC_COLUMNS: Record<string, keyof MetricColumns> = {
  reactions: "reactions",
  likes: "likes",
  comments: "comments",
  replies: "comments",
  shares: "shares",
  reposts: "reposts",
  retweets: "reposts",
  saves: "saves",
  reach: "reach",
  impressions: "impressions",
  views: "views",
  videoviews: "views",
  clicks: "clicks",
  linkclicks: "clicks",
  follows: "follows",
  engagementrate: "engagementRate",
};

export type MetricColumns = {
  reactions: number | null;
  likes: number | null;
  comments: number | null;
  shares: number | null;
  reposts: number | null;
  saves: number | null;
  reach: number | null;
  impressions: number | null;
  views: number | null;
  clicks: number | null;
  follows: number | null;
  engagementRate: string | null;
};

export function mapMetrics(metrics: BMetric[] | null | undefined): MetricColumns {
  const out: MetricColumns = {
    reactions: null,
    likes: null,
    comments: null,
    shares: null,
    reposts: null,
    saves: null,
    reach: null,
    impressions: null,
    views: null,
    clicks: null,
    follows: null,
    engagementRate: null,
  };
  for (const m of metrics ?? []) {
    if (m.value === null || m.value === undefined || !Number.isFinite(Number(m.value))) continue;
    const col = METRIC_COLUMNS[m.type.toLowerCase().replace(/[^a-z]/g, "")];
    if (!col) continue;
    if (col === "engagementRate") out.engagementRate = Number(m.value).toFixed(4);
    else out[col] = Math.round(Number(m.value));
  }
  return out;
}

/** Post format from the network-specific metadata (reel, story, carousel, post, …). */
export function postFormat(p: Pick<BPost, "metadata" | "assets">): string | null {
  const md = p.metadata ?? {};
  for (const [k, v] of Object.entries(md)) if (k.endsWith("Type") && typeof v === "string" && v) return v.toLowerCase();
  return null;
}

export function mediaType(p: Pick<BPost, "assets">): string {
  const a = (p.assets ?? []).filter((x) => x?.type);
  if (!a.length) return "text";
  if (a.some((x) => x.type?.toLowerCase() === "video")) return "video";
  if (a.length > 1) return "carousel";
  return a[0].type!.toLowerCase();
}

/** Product handles linked from post text (…/products/<handle>). */
export function linkedHandles(text: string | null | undefined): string[] {
  if (!text) return [];
  const out = new Set<string>();
  for (const m of text.matchAll(/\/products\/([a-z0-9][a-z0-9-]*)/gi)) out.add(m[1].toLowerCase());
  return [...out];
}

/* ───────────────────────────── Persistence ───────────────────────────── */

async function upsertChannels(channels: BChannel[]) {
  const map = new Map<string, string>();
  for (const c of channels) {
    const [row] = await db()
      .insert(schema.socialChannels)
      .values({
        bufferId: c.id,
        service: c.service.toLowerCase(),
        name: c.name,
        displayName: c.displayName,
        avatar: c.avatar,
        isDisconnected: c.isDisconnected,
        isLocked: c.isLocked,
        timezone: c.timezone,
        syncedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: schema.socialChannels.bufferId,
        set: {
          service: c.service.toLowerCase(),
          name: c.name,
          displayName: c.displayName,
          avatar: c.avatar,
          isDisconnected: c.isDisconnected,
          isLocked: c.isLocked,
          timezone: c.timezone,
          syncedAt: new Date(),
        },
      })
      .returning({ id: schema.socialChannels.id });
    map.set(c.id, row.id);
  }
  return map;
}

async function channelIdMap(): Promise<Map<string, string>> {
  const rows = await db().select({ id: schema.socialChannels.id, bufferId: schema.socialChannels.bufferId }).from(schema.socialChannels);
  return new Map(rows.filter((r) => r.bufferId).map((r) => [r.bufferId!, r.id]));
}

type CampaignTagIndex = { id: string; tags: string[] }[];

async function campaignTagIndex(): Promise<CampaignTagIndex> {
  const rows = await db().select({ id: schema.campaigns.id, tags: schema.campaigns.bufferTagIds }).from(schema.campaigns);
  return rows.filter((r) => r.tags.length > 0);
}

export async function upsertPost(p: BPost, channelUuid: string, campaigns: CampaignTagIndex) {
  const m = mapMetrics(p.metrics);
  const tagIds = (p.tags ?? []).map((t) => t.id);
  const campaign = campaigns.find((c) => c.tags.some((t) => tagIds.includes(t)));
  const values = {
    bufferId: p.id,
    channelId: channelUuid,
    status: p.status,
    text: p.text,
    postType: postFormat(p),
    mediaType: mediaType(p),
    via: p.via,
    dueAt: p.dueAt ? new Date(p.dueAt) : null,
    sentAt: p.sentAt ? new Date(p.sentAt) : null,
    createdAtSource: p.createdAt ? new Date(p.createdAt) : null,
    externalLink: p.externalLink,
    tagIds,
    tagNames: (p.tags ?? []).map((t) => t.name),
    ...m,
    metrics: (p.metrics ?? []).filter((x) => x.value !== null).map((x) => ({ type: x.type, value: Number(x.value), unit: x.unit ?? undefined })),
    metricsUpdatedAt: p.metricsUpdatedAt ? new Date(p.metricsUpdatedAt) : null,
    source: "buffer" as const,
    syncedAt: new Date(),
  };
  const existing = await db().select({ id: schema.socialPosts.id, campaignId: schema.socialPosts.campaignId }).from(schema.socialPosts).where(eq(schema.socialPosts.bufferId, p.id)).limit(1);
  let id: string;
  if (existing[0]) {
    id = existing[0].id;
    // A campaign chosen by hand is kept; tag-based matching only fills an empty campaign.
    await db()
      .update(schema.socialPosts)
      .set({ ...values, campaignId: existing[0].campaignId ?? campaign?.id ?? null })
      .where(eq(schema.socialPosts.id, id));
  } else {
    const [row] = await db()
      .insert(schema.socialPosts)
      .values({ ...values, campaignId: campaign?.id ?? null })
      .returning({ id: schema.socialPosts.id });
    id = row.id;
  }

  if (values.metrics.length && p.metricsUpdatedAt) {
    const snapshot = Object.fromEntries(values.metrics.map((x) => [x.type, x.value]));
    await db()
      .insert(schema.socialMetricSnapshots)
      .values({ postId: id, capturedOn: localDate(new Date(p.metricsUpdatedAt)), metrics: snapshot })
      .onConflictDoUpdate({ target: [schema.socialMetricSnapshots.postId, schema.socialMetricSnapshots.capturedOn], set: { metrics: snapshot } });
  }

  const handles = linkedHandles(p.text);
  if (handles.length) {
    const prods = await db().select({ id: schema.products.id }).from(schema.products).where(inArray(schema.products.handle, handles));
    for (const pr of prods) {
      await db().insert(schema.socialPostProducts).values({ postId: id, productId: pr.id, matchedBy: "link" }).onConflictDoNothing();
    }
  }
  return { id, created: !existing[0] };
}

/* ───────────────────────────── Orchestration ───────────────────────────── */

async function resolveOrganization(client: BufferClient): Promise<string> {
  if (client.organizationId) return client.organizationId;
  const data = await client.request<{ account: { organizations: { id: string; name: string }[] } }>(ACCOUNT_QUERY);
  const orgs = data.account.organizations;
  if (orgs.length !== 1) throw new BufferError("Choose the Buffer organization to import in Settings → Integrations → Buffer.", "config");
  const creds = await getCredentials("buffer");
  if (creds) await saveCredentials("buffer", { ...creds, organizationId: orgs[0].id }, { organizationName: orgs[0].name }, null);
  return orgs[0].id;
}

export async function syncBufferChannels(opts: { trigger: Trigger; userId?: string | null }) {
  const client = await requireBufferClient();
  return withSyncLock("buffer:channels", async () => {
    const run = await SyncRun.start("buffer", "channels", opts.trigger, opts.userId);
    try {
      const organizationId = await resolveOrganization(client);
      const data = await client.request<{ channels: BChannel[] }>(CHANNELS_QUERY, { input: { organizationId } });
      run.processed = data.channels.length;
      const before = await channelIdMap();
      await upsertChannels(data.channels);
      run.created = data.channels.filter((c) => !before.has(c.id)).length;
      run.updated = run.processed - run.created;
      await run.finish();
    } catch (err) {
      await run.finish({ error: err });
      throw err;
    }
    return run;
  });
}

export async function syncBufferPosts(opts: { trigger: Trigger; userId?: string | null; full?: boolean }) {
  const client = await requireBufferClient();
  return withSyncLock("buffer:posts", async () => {
    const run = await SyncRun.start("buffer", "posts", opts.trigger, opts.userId);
    const cutoff = opts.full ? null : new Date(Date.now() - METRIC_WINDOW_DAYS * 86_400_000);
    let newest: Date | null = null;
    try {
      const organizationId = await resolveOrganization(client);
      let channels = await channelIdMap();
      const campaigns = await campaignTagIndex();
      let after: string | null = null;
      let pages = 0;
      outer: for (;;) {
        const data: PostsPage = await client.request<PostsPage>(POSTS_QUERY, {
          first: PAGE_SIZE,
          after,
          input: { organizationId, filter: { status: ["sent"] }, sort: [{ field: "dueAt", direction: "desc" }] },
        });
        pages++;
        for (const { node } of data.posts.edges) {
          const when = node.sentAt ?? node.dueAt;
          if (cutoff && when && new Date(when) < cutoff) break outer;
          run.processed++;
          try {
            let channelUuid = channels.get(node.channelId);
            if (!channelUuid) {
              // A channel added in Buffer after the last channel sync.
              const fresh = await client.request<{ channels: BChannel[] }>(CHANNELS_QUERY, { input: { organizationId } });
              await upsertChannels(fresh.channels);
              channels = await channelIdMap();
              channelUuid = channels.get(node.channelId);
              if (!channelUuid) throw new Error(`Channel ${node.channelId} is not visible to this API key`);
            }
            const res = await upsertPost(node, channelUuid, campaigns);
            res.created ? run.created++ : run.updated++;
            await run.resolveErrors(node.id);
            if (when && (!newest || new Date(when) > newest)) newest = new Date(when);
          } catch (err) {
            await run.recordError(node.id, err, { id: node.id, channelId: node.channelId, sentAt: node.sentAt });
          }
        }
        if (!data.posts.pageInfo.hasNextPage || !data.posts.pageInfo.endCursor) break;
        after = data.posts.pageInfo.endCursor;
        if (pages >= 200) break; // 20,000 posts: guard against a cursor loop
      }
      run.details = { pages, window: cutoff ? `${METRIC_WINDOW_DAYS} days` : "all" };
      await run.finish({ watermark: newest });
    } catch (err) {
      await run.finish({ error: err, watermark: newest });
      throw err;
    }
    return run;
  });
}

/** Channels first (posts reference them), then posts with their latest metrics. */
export async function runBufferSync(opts: { trigger: Trigger; userId?: string | null; full?: boolean }) {
  const out: Record<string, string> = {};
  for (const [name, fn] of [
    ["channels", () => syncBufferChannels(opts)],
    ["posts", () => syncBufferPosts(opts)],
  ] as const) {
    try {
      const res = await fn();
      out[name] = res === "locked" ? "already running" : "done";
    } catch (err) {
      out[name] = `failed: ${err instanceof Error ? err.message : String(err)}`;
      if (err instanceof BufferError && (err.kind === "auth" || err.kind === "config" || err.kind === "rate_limited")) break;
    }
  }
  return out;
}

/** Posts that a re-sync would no longer return are not deleted automatically: Buffer may hide old posts. */
export async function socialCounts() {
  const [r] = await db()
    .select({
      channels: sql<number>`(select count(*)::int from ${schema.socialChannels})`,
      posts: sql<number>`(select count(*)::int from ${schema.socialPosts})`,
      withMetrics: sql<number>`(select count(*)::int from ${schema.socialPosts} where ${schema.socialPosts.metricsUpdatedAt} is not null)`,
    })
    .from(sql`(select 1) as one`);
  return r;
}
