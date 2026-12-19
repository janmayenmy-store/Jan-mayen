/**
 * Manual data paths for metrics the Buffer API does not provide:
 * - Follower counts per channel (manual entry or CSV), stored as dated snapshots.
 * - Post analytics CSV (e.g. Buffer Analyze export or a network's own export) for posts or metrics outside
 *   what the API returns (older than the plan's window, or networks not connected to Buffer).
 * Imported values are stored as given, with source = "csv"; nothing is estimated.
 */
import { createHash } from "node:crypto";
import Papa from "papaparse";
import { and, eq, ilike, or } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { DomainError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { parseAmount, parseDate, type BankCsvMapping } from "./accounting";

export class SocialImportError extends DomainError {}

const ALIASES: Record<string, string[]> = {
  channel: ["channel", "profile", "account", "page", "channel name", "profile name"],
  service: ["service", "network", "platform", "social network"],
  date: ["date", "sent at", "published", "published at", "post date", "sent date", "posted at", "time"],
  text: ["text", "post", "caption", "content", "message", "post text"],
  link: ["link", "url", "post link", "permalink", "external link"],
  likes: ["likes", "reactions", "like count"],
  comments: ["comments", "replies", "comment count"],
  shares: ["shares", "share count"],
  reposts: ["reposts", "retweets"],
  saves: ["saves", "saved"],
  reach: ["reach", "accounts reached"],
  impressions: ["impressions"],
  views: ["views", "video views", "plays"],
  clicks: ["clicks", "link clicks", "post clicks"],
  engagementRate: ["engagement rate", "eng. rate", "engagement rate (%)", "er"],
  followers: ["followers", "follower count", "audience", "fans"],
};

function headerMap(headers: string[]) {
  const map: Record<string, string> = {};
  for (const [key, names] of Object.entries(ALIASES)) {
    const h = headers.find((x) => names.includes(x.trim().toLowerCase()));
    if (h) map[key] = h;
  }
  return map;
}

function detectDateFormat(sample: string): BankCsvMapping["dateFormat"] {
  const s = sample.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return "YYYY-MM-DD";
  if (/^\d{1,2}\s+[A-Za-z]{3}/.test(s)) return "DD MMM YYYY";
  if (/^\d{1,2}-\d{1,2}-\d{4}/.test(s)) return "DD-MM-YYYY";
  return "DD/MM/YYYY";
}

async function findOrCreateChannel(service: string, name: string) {
  const svc = service.trim().toLowerCase();
  const nm = name.trim();
  const [existing] = await db()
    .select()
    .from(schema.socialChannels)
    .where(and(eq(schema.socialChannels.service, svc), or(ilike(schema.socialChannels.name, nm), ilike(schema.socialChannels.displayName, nm))))
    .limit(1);
  if (existing) return existing.id;
  const [c] = await db().insert(schema.socialChannels).values({ service: svc, name: nm, displayName: nm }).returning({ id: schema.socialChannels.id });
  return c.id;
}

export async function recordFollowerSnapshot(userId: string, input: { channelId: string; date: string; followers: number; source?: "manual" | "csv" }) {
  if (!Number.isInteger(input.followers) || input.followers < 0) throw new SocialImportError("Followers must be a whole number");
  await db()
    .insert(schema.socialFollowerSnapshots)
    .values({ channelId: input.channelId, snapshotDate: input.date, followers: input.followers, source: input.source ?? "manual", createdBy: userId })
    .onConflictDoUpdate({
      target: [schema.socialFollowerSnapshots.channelId, schema.socialFollowerSnapshots.snapshotDate],
      set: { followers: input.followers, source: input.source ?? "manual", createdBy: userId },
    });
  await audit({ userId, action: "social.followers.record", entityType: "social_channel", entityId: input.channelId, summary: `${input.date}: ${input.followers}` });
}

/** CSV with columns: channel (name), network, date, followers. */
export async function importFollowersCsv(userId: string, text: string) {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy" });
  const h = headerMap(parsed.meta.fields ?? []);
  if (!h.channel || !h.date || !h.followers) throw new SocialImportError("The file needs channel, date and followers columns (network is recommended)");
  const fmt = detectDateFormat(parsed.data[0]?.[h.date] ?? "");
  let imported = 0;
  const skipped: { row: number; error: string }[] = [];
  for (const [i, row] of parsed.data.entries()) {
    const date = parseDate(row[h.date] ?? "", fmt);
    const followers = parseAmount(row[h.followers]);
    if (!date || followers === null) {
      skipped.push({ row: i + 2, error: "Invalid date or follower count" });
      continue;
    }
    const channelId = await findOrCreateChannel(h.service ? row[h.service] || "other" : "other", row[h.channel]);
    await recordFollowerSnapshot(userId, { channelId, date, followers: Math.round(followers), source: "csv" });
    imported++;
  }
  return { imported, skipped };
}

/** Post analytics CSV. Rows are matched to existing posts by link, else stored as CSV posts (de-duplicated). */
export async function importPostsCsv(userId: string, text: string) {
  const parsed = Papa.parse<Record<string, string>>(text.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy" });
  const h = headerMap(parsed.meta.fields ?? []);
  if (!h.date || (!h.channel && !h.service)) throw new SocialImportError("The file needs a date column and a channel or network column");
  const fmt = detectDateFormat(parsed.data[0]?.[h.date] ?? "");
  const num = (row: Record<string, string>, key: string) => (h[key] ? parseAmount(row[h[key]]) : null);
  let created = 0;
  let updated = 0;
  const skipped: { row: number; error: string }[] = [];
  for (const [i, row] of parsed.data.entries()) {
    const date = parseDate((row[h.date] ?? "").slice(0, 11).trim(), fmt) ?? parseDate((row[h.date] ?? "").split(/[ T]/)[0], fmt);
    if (!date) {
      skipped.push({ row: i + 2, error: `Unrecognised date "${row[h.date] ?? ""}"` });
      continue;
    }
    const service = (h.service ? row[h.service] : "other") || "other";
    const channelName = (h.channel ? row[h.channel] : service) || service;
    const channelId = await findOrCreateChannel(service, channelName);
    const link = h.link ? row[h.link]?.trim() || null : null;
    const postText = h.text ? row[h.text] ?? null : null;
    const er = num(row, "engagementRate");
    const metrics = {
      likes: num(row, "likes"),
      comments: num(row, "comments"),
      shares: num(row, "shares"),
      reposts: num(row, "reposts"),
      saves: num(row, "saves"),
      reach: num(row, "reach"),
      impressions: num(row, "impressions"),
      views: num(row, "views"),
      clicks: num(row, "clicks"),
    };
    const ints = Object.fromEntries(Object.entries(metrics).map(([k, v]) => [k, v === null ? null : Math.round(v)])) as Record<keyof typeof metrics, number | null>;
    const raw = Object.entries(ints)
      .filter(([, v]) => v !== null)
      .map(([type, value]) => ({ type, value: value as number }));
    // ER given as "4.2%" or "4.2" is a percentage; "0.042" is a fraction.
    const engagementRate = er === null ? null : (er <= 1 && !String(row[h.engagementRate!]).includes("%") ? er * 100 : er).toFixed(4);
    const values = {
      ...ints,
      engagementRate,
      metrics: raw,
      metricsUpdatedAt: new Date(),
    };
    const [byLink] = link ? await db().select({ id: schema.socialPosts.id }).from(schema.socialPosts).where(eq(schema.socialPosts.externalLink, link)).limit(1) : [];
    if (byLink) {
      // Only fill metrics the file provides; never blank out values that came from Buffer.
      const patch = Object.fromEntries(Object.entries(values).filter(([, v]) => v !== null && !(Array.isArray(v) && v.length === 0)));
      await db().update(schema.socialPosts).set(patch).where(eq(schema.socialPosts.id, byLink.id));
      updated++;
      continue;
    }
    const key = `csv:${createHash("sha256").update(`${service}|${channelName}|${date}|${link ?? ""}|${(postText ?? "").slice(0, 200)}`).digest("hex").slice(0, 32)}`;
    const res = await db()
      .insert(schema.socialPosts)
      .values({ bufferId: key, channelId, status: "sent", text: postText, externalLink: link, sentAt: new Date(`${date}T12:00:00+08:00`), source: "csv", ...values })
      .onConflictDoUpdate({ target: schema.socialPosts.bufferId, set: values })
      .returning({ inserted: schema.socialPosts.createdAt });
    if (res.length) created++;
  }
  await audit({ userId, action: "social.posts.import", summary: `${created} posts, ${updated} matched by link, ${skipped.length} skipped` });
  return { created, updated, skipped };
}
