/**
 * Campaign set-up and the attribution read models behind the Marketing screens.
 *
 * Attribution follows services/analytics/marketing.ts exactly: an order counts for a campaign only when its
 * last-visit utm_campaign matches the campaign's UTM value or it used one of the campaign's discount codes,
 * within the campaign dates plus a 7-day grace period. Clicks, views and engagement never become sales.
 *
 * Nothing here writes to Shopify or Buffer. Buffer tag IDs only decide which synced posts belong to a campaign.
 */
import Papa from "papaparse";
import { and, eq, inArray, sql, type SQL } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { BUSINESS_TZ, addDays, localDate, periodBounds, startOfLocalDay, type Period } from "@/lib/dates";
import { likeTerm } from "@/lib/page";
import { ATTRIBUTION_GRACE_DAYS } from "./analytics/marketing";
import { parseAmount, parseDateAuto } from "./accounting";

export class CampaignError extends DomainError {}

async function rows<T = Record<string, unknown>>(q: SQL): Promise<T[]> {
  return (await db().execute(q)).rows as T[];
}
const num = (v: unknown) => (v === null || v === undefined ? 0 : Number(v));
const uniq = (xs: string[]) => [...new Set(xs)];

export const CAMPAIGN_STATUSES = ["planned", "active", "completed", "cancelled"] as const;
export type CampaignStatus = (typeof CAMPAIGN_STATUSES)[number];
export const CAMPAIGN_STATUS_LABEL: Record<CampaignStatus, string> = { planned: "Planned", active: "Active", completed: "Completed", cancelled: "Cancelled" };

const zDay = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Use YYYY-MM-DD");
const text = (max: number) =>
  z
    .string()
    .trim()
    .max(max)
    .nullish()
    .transform((v) => (v ? v : null));
const list = z.array(z.string()).nullish().transform((v) => v ?? []);

export const campaignInput = z
  .object({
    code: z
      .string()
      .trim()
      .min(2, "At least 2 characters")
      .max(40)
      .regex(/^[A-Za-z0-9][A-Za-z0-9_-]*$/, "Letters, numbers, - and _ only")
      .transform((s) => s.toUpperCase()),
    name: z.string().trim().min(2, "Enter the campaign name").max(160),
    objective: text(500),
    channels: list.transform((xs) => uniq(xs.map((x) => x.trim().toLowerCase()).filter(Boolean))),
    startDate: zDay,
    endDate: zDay.nullish().transform((v) => v ?? null),
    budget: z
      .number()
      .min(0, "The budget cannot be negative")
      .max(100_000_000)
      .nullish()
      .transform((v) => Math.round((v ?? 0) * 100) / 100),
    targetAudience: text(500),
    status: z.enum(CAMPAIGN_STATUSES).default("planned"),
    utmCampaign: z
      .string()
      .trim()
      .max(120)
      .nullish()
      .transform((v) => (v ? v.toLowerCase() : null))
      .refine((v) => v === null || !/\s/.test(v), "UTM values cannot contain spaces"),
    discountCodes: list.transform((xs) => uniq(xs.map((x) => x.trim().toUpperCase()).filter(Boolean))),
    bufferTagIds: list.transform((xs) => uniq(xs.map((x) => x.trim()).filter(Boolean))),
    notes: text(4000),
  })
  .superRefine((v, ctx) => {
    if (v.endDate && v.endDate < v.startDate) ctx.addIssue({ code: "custom", path: ["endDate"], message: "The end date must be on or after the start date" });
  });
export type CampaignInput = z.infer<typeof campaignInput>;

function toRow(input: CampaignInput) {
  return { ...input, budget: input.budget.toFixed(2) };
}

/** Posts carrying one of the campaign's Buffer tags and not yet assigned to any campaign are linked to it. */
async function linkPostsByTags(campaignId: string, tagIds: string[]) {
  if (!tagIds.length) return 0;
  const res = await db().execute(sql`
    UPDATE social_posts SET campaign_id = ${campaignId}
    WHERE campaign_id IS NULL AND tag_ids && ${sql.param(tagIds)}::text[]
  `);
  return res.rowCount ?? 0;
}

/**
 * Other campaigns whose dates overlap and share a UTM value or discount code. Such orders count for both
 * campaigns, so summing campaign revenue would double count them.
 */
export async function attributionOverlaps(c: { id?: string | null; startDate: string; endDate: string | null; utmCampaign: string | null; discountCodes: string[] }) {
  if (!c.utmCampaign && !c.discountCodes.length) return [];
  const end = addDays(c.endDate ?? localDate(), ATTRIBUTION_GRACE_DAYS);
  const data = await rows<{ id: string; code: string; name: string; utm: boolean; codes: string[] | null }>(sql`
    SELECT x.id, x.code, x.name,
           (${c.utmCampaign ?? ""} <> '' AND lower(x.utm_campaign) = ${c.utmCampaign ?? ""}) AS utm,
           ARRAY(SELECT upper(dc) FROM unnest(x.discount_codes) dc WHERE upper(dc) = ANY(${sql.param(c.discountCodes)}::text[])) AS codes
    FROM campaigns x
    WHERE (${c.id ?? null}::uuid IS NULL OR x.id <> ${c.id ?? null}::uuid)
      AND x.start_date <= ${end}
      AND COALESCE(x.end_date, CURRENT_DATE) + ${ATTRIBUTION_GRACE_DAYS}::int >= ${c.startDate}::date
  `);
  return data
    .filter((r) => r.utm || (r.codes ?? []).length)
    .map((r) => ({ id: r.id, code: r.code, name: r.name, shared: [...(r.utm ? [`UTM "${c.utmCampaign}"`] : []), ...(r.codes ?? [])] }));
}

function overlapMessage(o: Awaited<ReturnType<typeof attributionOverlaps>>) {
  if (!o.length) return null;
  return `Shares ${o.map((x) => `${x.shared.join(", ")} with ${x.name} (${x.code})`).join("; ")} over overlapping dates. Matching orders count for both campaigns.`;
}

export async function createCampaign(userId: string, raw: unknown) {
  const input = campaignInput.parse(raw);
  const [row] = await db()
    .insert(schema.campaigns)
    .values({ ...toRow(input), createdBy: userId })
    .returning();
  const linked = await linkPostsByTags(row.id, input.bufferTagIds);
  await audit({ userId, action: "campaign.create", entityType: "campaign", entityId: row.id, summary: `${row.code} ${row.name}`, after: row });
  const warning = overlapMessage(await attributionOverlaps({ ...input, id: row.id }));
  return { id: row.id, linkedPosts: linked, message: warning ?? (linked ? `Campaign created; ${linked} tagged post(s) linked.` : "Campaign created.") };
}

export async function updateCampaign(userId: string, id: string, raw: unknown) {
  const input = campaignInput.parse(raw);
  const [before] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!before) throw new CampaignError("Campaign not found");
  const [after] = await db()
    .update(schema.campaigns)
    .set({ ...toRow(input), updatedAt: new Date() })
    .where(eq(schema.campaigns.id, id))
    .returning();
  const linked = await linkPostsByTags(id, input.bufferTagIds.filter((t) => !before.bufferTagIds.includes(t)));
  await audit({ userId, action: "campaign.update", entityType: "campaign", entityId: id, summary: `${after.code} ${after.name}`, before, after });
  const warning = overlapMessage(await attributionOverlaps({ ...input, id }));
  return { id, linkedPosts: linked, message: warning ?? (linked ? `Saved; ${linked} more tagged post(s) linked.` : "Saved.") };
}

/** Only a campaign with no spend recorded against it can be deleted; otherwise cancel it so the history stays. */
export async function deleteCampaign(userId: string, id: string) {
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  if (!c) throw new CampaignError("Campaign not found");
  const [{ n }] = await rows<{ n: number }>(sql`SELECT COUNT(*)::int AS n FROM expenses WHERE campaign_id = ${id}`);
  if (n > 0) throw new CampaignError(`${n} expense(s) are linked to this campaign. Set its status to Cancelled instead, so the spend history is kept.`);
  await db().delete(schema.campaigns).where(eq(schema.campaigns.id, id));
  await audit({ userId, action: "campaign.delete", entityType: "campaign", entityId: id, summary: `${c.code} ${c.name}`, before: c });
  return { message: "Campaign deleted. Its posts are no longer linked to a campaign." };
}

export async function setCampaignProducts(userId: string, id: string, productIds: string[]) {
  const ids = uniq(productIds);
  await db().transaction(async (tx) => {
    await tx.delete(schema.campaignProducts).where(eq(schema.campaignProducts.campaignId, id));
    if (ids.length) await tx.insert(schema.campaignProducts).values(ids.map((productId) => ({ campaignId: id, productId })));
  });
  await audit({ userId, action: "campaign.products", entityType: "campaign", entityId: id, summary: `${ids.length} product(s)` });
  return { message: `${ids.length} product(s) linked.` };
}

/** Assigns a post to a campaign by hand (or clears it). A manual choice is kept by later Buffer syncs. */
export async function setPostCampaign(userId: string, postId: string, campaignId: string | null) {
  const [p] = await db().select({ id: schema.socialPosts.id, campaignId: schema.socialPosts.campaignId }).from(schema.socialPosts).where(eq(schema.socialPosts.id, postId));
  if (!p) throw new CampaignError("Post not found");
  await db().update(schema.socialPosts).set({ campaignId }).where(eq(schema.socialPosts.id, postId));
  await audit({ userId, action: "social.post.campaign", entityType: "social_post", entityId: postId, before: { campaignId: p.campaignId }, after: { campaignId } });
  return { message: campaignId ? "Post linked to the campaign." : "Post removed from its campaign." };
}

/* ───────────────────────────── Sessions (manual / CSV) ───────────────────────────── */

export const trafficInput = z.object({
  date: zDay,
  sessions: z.number().int("Sessions must be a whole number").min(0).max(100_000_000),
});

export async function recordTraffic(userId: string, campaignId: string, entries: { date: string; sessions: number }[], source: "manual" | "csv") {
  for (const e of entries) {
    await db()
      .insert(schema.campaignTraffic)
      .values({ campaignId, trafficDate: e.date, sessions: e.sessions, source })
      .onConflictDoUpdate({ target: [schema.campaignTraffic.campaignId, schema.campaignTraffic.trafficDate], set: { sessions: e.sessions, source } });
  }
  await audit({ userId, action: "campaign.traffic", entityType: "campaign", entityId: campaignId, summary: `${entries.length} day(s) of sessions (${source})` });
}

/** CSV with a date column and a sessions column (e.g. a Shopify Analytics or Google Analytics export filtered to the campaign). */
export async function importTrafficCsv(userId: string, campaignId: string, textIn: string) {
  const parsed = Papa.parse<Record<string, string>>(textIn.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy" });
  const fields = parsed.meta.fields ?? [];
  const dateCol = fields.find((f) => /^(date|day|traffic date)$/i.test(f.trim()));
  const sessCol = fields.find((f) => /^(sessions|online store sessions|visits)$/i.test(f.trim()));
  if (!dateCol || !sessCol) throw new CampaignError("The file needs a date column and a sessions column");
  const entries: { date: string; sessions: number }[] = [];
  const skipped: { row: number; error: string }[] = [];
  for (const [i, r] of parsed.data.entries()) {
    const raw = (r[dateCol] ?? "").trim();
    const date = parseDateAuto(raw) ?? parseDateAuto(raw.split(/[ T]/)[0]);
    const s = parseAmount(r[sessCol]);
    if (!date || s === null || s < 0 || !Number.isInteger(s)) {
      skipped.push({ row: i + 2, error: "Invalid date or sessions" });
      continue;
    }
    entries.push({ date, sessions: s });
  }
  if (entries.length) await recordTraffic(userId, campaignId, entries, "csv");
  return { imported: entries.length, skipped };
}

/* ───────────────────────────── Read models ───────────────────────────── */

export async function campaignOptions(opts: { includeCancelled?: boolean } = {}) {
  const data = await rows<{ id: string; code: string; name: string; status: string }>(sql`
    SELECT id, code, name, status FROM campaigns
    WHERE ${opts.includeCancelled ? sql`TRUE` : sql`status <> 'cancelled'`}
    ORDER BY start_date DESC LIMIT 300
  `);
  return data.map((c) => ({ value: c.id, label: `${c.name} (${c.code})`, status: c.status }));
}

/** Buffer tags seen on synced posts (the tag list itself is managed in Buffer). */
export async function bufferTagOptions() {
  const data = await rows<{ id: string; name: string; posts: number }>(sql`
    SELECT t.id, MAX(t.name) AS name, COUNT(*)::int AS posts
    FROM social_posts sp, unnest(sp.tag_ids, sp.tag_names) AS t(id, name)
    WHERE t.id IS NOT NULL
    GROUP BY t.id ORDER BY MAX(t.name)
  `);
  return data.map((t) => ({ value: t.id, label: `${t.name ?? t.id} (${t.posts} post${t.posts === 1 ? "" : "s"})` }));
}

export async function getCampaign(id: string) {
  const [c] = await db().select().from(schema.campaigns).where(eq(schema.campaigns.id, id));
  return c ?? null;
}

/** Window used for attribution: campaign dates plus the grace period, as local dates (inclusive). */
export function attributionWindow(c: { startDate: string; endDate: string | null }) {
  const end = c.endDate ?? localDate();
  return { start: c.startDate, end: addDays(end, ATTRIBUTION_GRACE_DAYS), campaignEnd: end };
}

function matchSql(utm: string, codes: string[]) {
  return sql`((${utm} <> '' AND lower(o.utm_campaign) = ${utm})
    OR (${codes.length > 0} AND EXISTS (SELECT 1 FROM unnest(o.discount_codes) dc WHERE upper(dc) = ANY(${sql.param(codes)}::text[]))))`;
}

function campaignKeys(c: { utmCampaign: string | null; discountCodes: string[] }) {
  return { utm: (c.utmCampaign ?? "").trim().toLowerCase(), codes: c.discountCodes.map((x) => x.trim().toUpperCase()).filter(Boolean) };
}

/** Orders attributed to the campaign, newest first, with the rule each one matched. No customer PII. */
export async function campaignOrders(c: { startDate: string; endDate: string | null; utmCampaign: string | null; discountCodes: string[] }, limit = 200) {
  const { utm, codes } = campaignKeys(c);
  if (!utm && !codes.length) return { rows: [], total: 0 };
  const w = attributionWindow(c);
  const data = await rows(sql`
    WITH att AS (
      SELECT o.* FROM orders o
      WHERE NOT o.is_excluded AND o.processed_at >= ${startOfLocalDay(w.start)} AND o.processed_at < ${startOfLocalDay(addDays(w.end, 1))}
        AND ${matchSql(utm, codes)}
    ),
    ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns, SUM(r.cogs_reversed) AS cogs_rev FROM order_refunds r WHERE r.order_id IN (SELECT id FROM att) GROUP BY r.order_id)
    SELECT att.id, att.order_number, att.processed_at, att.channel, att.utm_source, att.utm_medium, att.utm_campaign, att.discount_codes,
           (${utm} <> '' AND lower(att.utm_campaign) = ${utm}) AS by_utm,
           ARRAY(SELECT upper(dc) FROM unnest(att.discount_codes) dc WHERE upper(dc) = ANY(${sql.param(codes)}::text[])) AS matched_codes,
           att.gross_sales - att.discount_amount - COALESCE(ret.returns, 0) AS net,
           att.gross_sales - att.discount_amount - COALESCE(ret.returns, 0) - (att.cogs - COALESCE(ret.cogs_rev, 0)) AS gp,
           (att.customer_id IS NOT NULL AND NOT EXISTS (
              SELECT 1 FROM orders e WHERE e.customer_id = att.customer_id AND NOT e.is_excluded AND e.processed_at < att.processed_at)) AS new_customer,
           (att.processed_at AT TIME ZONE ${BUSINESS_TZ})::date > ${w.campaignEnd}::date AS in_grace,
           COUNT(*) OVER() AS total_count
    FROM att LEFT JOIN ret ON ret.order_id = att.id
    ORDER BY att.processed_at DESC
    LIMIT ${limit}
  `);
  return {
    total: data.length ? num(data[0].total_count) : 0,
    rows: data.map((r) => ({
      id: r.id as string,
      orderNumber: r.order_number as string,
      processedAt: r.processed_at as string,
      channel: (r.channel as string | null) ?? null,
      utmSource: (r.utm_source as string | null) ?? null,
      utmMedium: (r.utm_medium as string | null) ?? null,
      byUtm: Boolean(r.by_utm),
      matchedCodes: (r.matched_codes as string[] | null) ?? [],
      net: num(r.net),
      grossProfit: num(r.gp),
      newCustomer: Boolean(r.new_customer),
      inGrace: Boolean(r.in_grace),
    })),
  };
}

/** Daily attributed net sales and linked spend over the attribution window (one unit, MYR). */
export async function campaignDaily(c: { id: string; startDate: string; endDate: string | null; utmCampaign: string | null; discountCodes: string[] }) {
  const { utm, codes } = campaignKeys(c);
  const w = attributionWindow(c);
  // Nothing can be attributed to days that have not happened yet.
  const today = localDate();
  const last = w.end < today ? w.end : today;
  const days = Math.max(0, Math.min(400, Math.round((Date.parse(last) - Date.parse(w.start)) / 86_400_000) + 1));
  const sales = new Map<string, number>();
  if (utm || codes.length) {
    const data = await rows<{ d: string; net: string }>(sql`
      WITH att AS (
        SELECT o.* FROM orders o
        WHERE NOT o.is_excluded AND o.processed_at >= ${startOfLocalDay(w.start)} AND o.processed_at < ${startOfLocalDay(addDays(w.end, 1))}
          AND ${matchSql(utm, codes)}
      ),
      ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns FROM order_refunds r WHERE r.order_id IN (SELECT id FROM att) GROUP BY r.order_id)
      SELECT to_char((att.processed_at AT TIME ZONE ${BUSINESS_TZ})::date, 'YYYY-MM-DD') AS d,
             SUM(att.gross_sales - att.discount_amount - COALESCE(ret.returns, 0)) AS net
      FROM att LEFT JOIN ret ON ret.order_id = att.id GROUP BY 1
    `);
    for (const r of data) sales.set(r.d, Number(r.net));
  }
  const spendRows = await rows<{ d: string; spend: string }>(sql`
    SELECT to_char(expense_date, 'YYYY-MM-DD') AS d, SUM(total) AS spend FROM expenses
    WHERE campaign_id = ${c.id} AND status = 'posted' AND expense_date BETWEEN ${w.start} AND ${w.end} GROUP BY 1
  `);
  const spend = new Map(spendRows.map((r) => [r.d, Number(r.spend)]));
  const out: { label: string; sales: number; spend: number }[] = [];
  for (let i = 0; i < days; i++) {
    const d = addDays(w.start, i);
    out.push({ label: d, sales: Math.round((sales.get(d) ?? 0) * 100) / 100, spend: Math.round((spend.get(d) ?? 0) * 100) / 100 });
  }
  return out;
}

export async function campaignExpenses(id: string) {
  const data = await rows(sql`
    SELECT e.id, e.expense_no, e.expense_date, e.description, e.payee, e.total, e.status, c.name AS category,
           (SELECT je.id FROM journal_entries je WHERE je.source_type = 'expense' AND je.source_id = e.id::text AND je.source_event = 'main' LIMIT 1) AS journal_id
    FROM expenses e JOIN expense_categories c ON c.id = e.category_id
    WHERE e.campaign_id = ${id}
    ORDER BY e.expense_date DESC, e.expense_no DESC
  `);
  return data.map((r) => ({
    id: r.id as string,
    expenseNo: r.expense_no as string,
    date: r.expense_date as string,
    description: r.description as string,
    payee: (r.payee as string | null) ?? null,
    total: num(r.total),
    status: r.status as string,
    category: r.category as string,
    journalId: (r.journal_id as string | null) ?? null,
  }));
}

export async function campaignPosts(id: string) {
  const data = await rows(sql`
    SELECT sp.id, sp.text, sp.external_link, COALESCE(sp.sent_at, sp.due_at) AS sent_at, c.service, COALESCE(c.display_name, c.name) AS channel,
           COALESCE(sp.post_type, sp.media_type) AS format, sp.reach, sp.views, sp.clicks, sp.engagement_rate,
           (COALESCE(sp.reactions,0) + COALESCE(sp.likes,0) + COALESCE(sp.comments,0) + COALESCE(sp.shares,0) + COALESCE(sp.reposts,0) + COALESCE(sp.saves,0)) AS engagements,
           sp.metrics_updated_at
    FROM social_posts sp JOIN social_channels c ON c.id = sp.channel_id
    WHERE sp.campaign_id = ${id}
    ORDER BY COALESCE(sp.sent_at, sp.due_at) DESC NULLS LAST
    LIMIT 200
  `);
  return data.map((r) => ({
    id: r.id as string,
    text: (r.text as string | null) ?? null,
    link: (r.external_link as string | null) ?? null,
    sentAt: (r.sent_at as string | null) ?? null,
    service: r.service as string,
    channel: r.channel as string,
    format: (r.format as string | null) ?? null,
    reach: r.reach === null ? null : num(r.reach),
    views: r.views === null ? null : num(r.views),
    clicks: r.clicks === null ? null : num(r.clicks),
    engagementRate: r.engagement_rate === null ? null : num(r.engagement_rate) / 100,
    engagements: num(r.engagements),
    hasMetrics: r.metrics_updated_at !== null,
  }));
}

/**
 * Sales of the campaign's products over the campaign dates, from every order (not only attributed ones),
 * next to the same number of days before the campaign. A comparison, not attribution.
 */
export async function campaignProductSales(c: { id: string; startDate: string; endDate: string | null }) {
  const end = c.endDate ?? localDate();
  const len = Math.round((Date.parse(end) - Date.parse(c.startDate)) / 86_400_000) + 1;
  const before = { start: addDays(c.startDate, -len), end: addDays(c.startDate, -1) };
  const during = periodBounds({ start: c.startDate, end });
  const prior = periodBounds(before);
  const data = await rows(sql`
    SELECT p.id, p.title, p.handle,
           COALESCE(SUM(ol.quantity) FILTER (WHERE o.processed_at >= ${during.from} AND o.processed_at < ${during.to}), 0)::int AS units,
           COALESCE(SUM(ol.gross_amount - ol.discount_amount) FILTER (WHERE o.processed_at >= ${during.from} AND o.processed_at < ${during.to}), 0) AS sales,
           COALESCE(SUM(ol.quantity) FILTER (WHERE o.processed_at >= ${prior.from} AND o.processed_at < ${prior.to}), 0)::int AS units_before
    FROM campaign_products cp
    JOIN products p ON p.id = cp.product_id
    LEFT JOIN order_lines ol ON ol.product_id = p.id
    LEFT JOIN orders o ON o.id = ol.order_id AND NOT o.is_excluded
    WHERE cp.campaign_id = ${c.id}
    GROUP BY p.id ORDER BY p.title
  `);
  return {
    days: len,
    before,
    rows: data.map((r) => ({ id: r.id as string, title: r.title as string, units: num(r.units), sales: num(r.sales), unitsBefore: num(r.units_before) })),
  };
}

export async function campaignTrafficRows(id: string) {
  const data = await db().select().from(schema.campaignTraffic).where(eq(schema.campaignTraffic.campaignId, id)).orderBy(schema.campaignTraffic.trafficDate);
  return data;
}

export async function productOptionsByIds(ids: string[]) {
  if (!ids.length) return [];
  return db().select({ id: schema.products.id, title: schema.products.title }).from(schema.products).where(inArray(schema.products.id, ids));
}

export async function productOptions(q?: string) {
  const data = await rows<{ id: string; title: string; status: string }>(sql`
    SELECT id, title, status FROM products
    WHERE ${q?.trim() ? sql`title ILIKE ${likeTerm(q.trim())}` : sql`TRUE`}
    ORDER BY (status = 'active') DESC, title LIMIT 500
  `);
  return data.map((p) => ({ value: p.id, label: p.status === "active" ? p.title : `${p.title} (${p.status})` }));
}

export async function campaignProductIds(id: string) {
  const data = await db().select({ productId: schema.campaignProducts.productId }).from(schema.campaignProducts).where(eq(schema.campaignProducts.campaignId, id));
  return data.map((d) => d.productId);
}

/* ───────────────────────────── Period attribution ───────────────────────────── */

const LOCAL_DAY = sql`(o.processed_at AT TIME ZONE ${BUSINESS_TZ})::date`;

/** CTE: campaign keys normalised, with the attribution window end. */
const CAMPAIGN_KEYS = sql`
  camp AS (
    SELECT c.id, c.code, c.name,
           NULLIF(lower(trim(COALESCE(c.utm_campaign, ''))), '') AS utm,
           ARRAY(SELECT upper(trim(x)) FROM unnest(c.discount_codes) x WHERE trim(x) <> '') AS codes,
           c.start_date, COALESCE(c.end_date, CURRENT_DATE) + ${ATTRIBUTION_GRACE_DAYS}::int AS end_grace
    FROM campaigns c
  )`;

const CAMPAIGN_MATCH = sql`${LOCAL_DAY} BETWEEN camp.start_date AND camp.end_grace
  AND ((camp.utm IS NOT NULL AND lower(o.utm_campaign) = camp.utm)
       OR (cardinality(camp.codes) > 0 AND EXISTS (SELECT 1 FROM unnest(o.discount_codes) dc WHERE upper(dc) = ANY(camp.codes))))`;

/**
 * Orders placed in the period, split into those attributed to at least one campaign and the rest.
 * Net sales = gross − discounts − returns refunded on those orders (whenever refunded), ex tax and shipping.
 */
export async function periodAttribution(p: Period) {
  const { from, to } = periodBounds(p);
  const [r] = await rows(sql`
    WITH ${CAMPAIGN_KEYS},
    po AS (SELECT o.* FROM orders o WHERE NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to}),
    ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns FROM order_refunds r WHERE r.order_id IN (SELECT id FROM po) GROUP BY r.order_id),
    flagged AS (
      SELECT o.id, o.gross_sales - o.discount_amount - COALESCE(ret.returns, 0) AS net,
             EXISTS (SELECT 1 FROM camp WHERE ${CAMPAIGN_MATCH}) AS attributed,
             (COALESCE(o.utm_campaign, o.utm_source, '') <> '') AS has_utm,
             cardinality(o.discount_codes) > 0 AS has_code
      FROM po o LEFT JOIN ret ON ret.order_id = o.id
    )
    SELECT COUNT(*)::int AS orders, COALESCE(SUM(net), 0) AS net,
           COUNT(*) FILTER (WHERE attributed)::int AS att_orders, COALESCE(SUM(net) FILTER (WHERE attributed), 0) AS att_net,
           COUNT(*) FILTER (WHERE NOT attributed AND (has_utm OR has_code))::int AS tagged_orders,
           COALESCE(SUM(net) FILTER (WHERE NOT attributed AND (has_utm OR has_code)), 0) AS tagged_net,
           COUNT(*) FILTER (WHERE NOT has_utm AND NOT has_code)::int AS untracked_orders,
           COALESCE(SUM(net) FILTER (WHERE NOT has_utm AND NOT has_code), 0) AS untracked_net
    FROM flagged
  `);
  return {
    orders: num(r.orders),
    net: num(r.net),
    attributedOrders: num(r.att_orders),
    attributedNet: num(r.att_net),
    taggedOrders: num(r.tagged_orders),
    taggedNet: num(r.tagged_net),
    untrackedOrders: num(r.untracked_orders),
    untrackedNet: num(r.untracked_net),
  };
}

/** Orders in the period grouped by UTM source / medium (last visit or first visit). */
export async function salesBySource(p: Period, touch: "last" | "first" = "last") {
  const { from, to } = periodBounds(p);
  const src = touch === "first" ? sql`o.first_utm_source` : sql`o.utm_source`;
  const medium = touch === "first" ? sql`NULL::text` : sql`o.utm_medium`;
  const data = await rows(sql`
    WITH po AS (SELECT o.* FROM orders o WHERE NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to}),
    ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns FROM order_refunds r WHERE r.order_id IN (SELECT id FROM po) GROUP BY r.order_id)
    SELECT COALESCE(NULLIF(lower(${src}), ''), CASE WHEN o.referrer_source IS NOT NULL AND o.referrer_source <> '' THEN 'referrer: ' || lower(o.referrer_source) END, '(no UTM or referrer)') AS source,
           COALESCE(NULLIF(lower(${medium}), ''), '') AS medium,
           COUNT(*)::int AS orders,
           SUM(o.gross_sales - o.discount_amount - COALESCE(ret.returns, 0)) AS net,
           SUM(o.discount_amount) AS discounts
    FROM po o LEFT JOIN ret ON ret.order_id = o.id
    GROUP BY 1, 2 ORDER BY 4 DESC NULLS LAST
    LIMIT 100
  `);
  return data.map((r) => ({ source: r.source as string, medium: (r.medium as string) || null, orders: num(r.orders), net: num(r.net), discounts: num(r.discounts) }));
}

/** Discount codes used on orders in the period, with the campaign(s) each code belongs to. */
export async function discountCodeUsage(p: Period) {
  const { from, to } = periodBounds(p);
  const data = await rows(sql`
    WITH po AS (SELECT o.* FROM orders o WHERE NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to}),
    ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns FROM order_refunds r WHERE r.order_id IN (SELECT id FROM po) GROUP BY r.order_id),
    used AS (
      SELECT upper(dc) AS code, o.id, o.gross_sales - o.discount_amount - COALESCE(ret.returns, 0) AS net, o.discount_amount,
             cardinality(o.discount_codes) AS code_count
      FROM po o LEFT JOIN ret ON ret.order_id = o.id, unnest(o.discount_codes) dc
    )
    SELECT u.code, COUNT(DISTINCT u.id)::int AS orders, SUM(u.net) AS net, SUM(u.discount_amount) AS discounts,
           BOOL_OR(u.code_count > 1) AS combined,
           (SELECT string_agg(c.name || ' (' || c.code || ')', ', ' ORDER BY c.start_date DESC) FROM campaigns c
              WHERE EXISTS (SELECT 1 FROM unnest(c.discount_codes) x WHERE upper(trim(x)) = u.code)) AS campaigns
    FROM used u GROUP BY u.code ORDER BY 3 DESC NULLS LAST LIMIT 200
  `);
  return data.map((r) => ({
    code: r.code as string,
    orders: num(r.orders),
    net: num(r.net),
    discounts: num(r.discounts),
    combined: Boolean(r.combined),
    campaigns: (r.campaigns as string | null) ?? null,
  }));
}

/** UTM campaign values on orders in the period, with the campaign each belongs to, to spot untracked campaigns. */
export async function utmCampaignUsage(p: Period) {
  const { from, to } = periodBounds(p);
  const data = await rows(sql`
    WITH po AS (SELECT o.* FROM orders o WHERE NOT o.is_excluded AND o.processed_at >= ${from} AND o.processed_at < ${to} AND COALESCE(o.utm_campaign, '') <> ''),
    ret AS (SELECT r.order_id, SUM(r.returns_amount) AS returns FROM order_refunds r WHERE r.order_id IN (SELECT id FROM po) GROUP BY r.order_id)
    SELECT lower(o.utm_campaign) AS utm, COUNT(*)::int AS orders, SUM(o.gross_sales - o.discount_amount - COALESCE(ret.returns, 0)) AS net,
           (SELECT string_agg(c.name || ' (' || c.code || ')', ', ') FROM campaigns c WHERE lower(trim(c.utm_campaign)) = lower(o.utm_campaign)) AS campaigns
    FROM po o LEFT JOIN ret ON ret.order_id = o.id
    GROUP BY 1, 4 ORDER BY 3 DESC NULLS LAST LIMIT 200
  `);
  return data.map((r) => ({ utm: r.utm as string, orders: num(r.orders), net: num(r.net), campaigns: (r.campaigns as string | null) ?? null }));
}

/** Marketing ledger spend by account for the period (what the P&L shows as marketing). */
export async function marketingSpendByAccount(p: Period) {
  const data = await rows(sql`
    SELECT a.code, a.name, SUM(jl.debit - jl.credit) AS amount
    FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE je.status = 'posted' AND a.subtype = 'marketing' AND je.entry_date BETWEEN ${p.start} AND ${p.end}
    GROUP BY a.code, a.name HAVING SUM(jl.debit - jl.credit) <> 0 ORDER BY a.code
  `);
  return data.map((r) => ({ code: r.code as string, name: r.name as string, amount: num(r.amount) }));
}

export async function campaignStatusCounts() {
  const data = await db()
    .select({ status: schema.campaigns.status, n: sql<number>`count(*)::int` })
    .from(schema.campaigns)
    .groupBy(schema.campaigns.status);
  return Object.fromEntries(data.map((d) => [d.status, Number(d.n)])) as Partial<Record<CampaignStatus, number>>;
}

export async function campaignExists(id: string) {
  const [c] = await db().select({ id: schema.campaigns.id }).from(schema.campaigns).where(and(eq(schema.campaigns.id, id)));
  return Boolean(c);
}
