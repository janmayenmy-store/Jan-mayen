/**
 * Shopify webhooks.
 *
 *  1. The route verifies the HMAC (X-Shopify-Hmac-Sha256) against the raw body with the app secret.
 *  2. The event is stored in webhook_events; the unique (provider, delivery id) index drops redeliveries.
 *  3. Processing re-reads the affected record from the Admin API (payloads can arrive out of order),
 *     so the ERP always stores Shopify's latest state.
 *  4. Unprocessed or failed events are retried by the worker; the scheduled incremental sync is the safety net.
 */
import { createHmac } from "node:crypto";
import { and, asc, eq, inArray, lt, or, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { env } from "@/lib/env";
import { safeEqual } from "@/lib/crypto";
import { logger } from "@/lib/logger";
import { requireShopifyClient, type ShopifyClient } from "./client";
import * as Q from "./queries";
import { markProductDeleted, refreshInventoryItem, syncCustomerById, syncOrderById, syncProductById } from "./sync";

export function verifyShopifyHmac(rawBody: string | Buffer, hmacHeader: string | null, secret: string | undefined): boolean {
  if (!hmacHeader || !secret) return false;
  const digest = createHmac("sha256", secret).update(rawBody).digest("base64");
  return safeEqual(digest, hmacHeader);
}

/** Topics the ERP subscribes to, and why. */
export const WEBHOOK_TOPICS = [
  "PRODUCTS_CREATE",
  "PRODUCTS_UPDATE",
  "PRODUCTS_DELETE",
  "INVENTORY_LEVELS_UPDATE",
  "INVENTORY_ITEMS_UPDATE",
  "ORDERS_CREATE",
  "ORDERS_UPDATED",
  "ORDERS_CANCELLED",
  "ORDERS_DELETE",
  "REFUNDS_CREATE",
  "FULFILLMENTS_CREATE",
  "FULFILLMENTS_UPDATE",
  "ORDER_TRANSACTIONS_CREATE",
  "CUSTOMERS_CREATE",
  "CUSTOMERS_UPDATE",
  "CUSTOMERS_DELETE",
  "APP_UNINSTALLED",
] as const;

export const webhookEndpoint = () => `${env().APP_URL.replace(/\/$/, "")}/api/webhooks/shopify`;

type Sub = { id: string; topic: string; uri: string };

export async function listWebhooks(client: ShopifyClient): Promise<Sub[]> {
  const out: Sub[] = [];
  for await (const page of client.paginate<{ webhookSubscriptions: { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: Sub[] } }, Sub>(
    Q.WEBHOOKS_QUERY,
    { first: 100 },
    (r) => r.webhookSubscriptions,
  )) {
    out.push(...page);
  }
  return out;
}

/** Creates any missing subscriptions pointing at this ERP. Existing subscriptions to other URLs are left alone. */
export async function registerWebhooks() {
  const client = await requireShopifyClient();
  const uri = webhookEndpoint();
  if (!uri.startsWith("https://")) {
    throw new Error("APP_URL must be a public https:// address before Shopify can deliver webhooks. The scheduled sync keeps data current meanwhile.");
  }
  const existing = await listWebhooks(client);
  const results: { topic: string; status: "exists" | "created" | "failed"; error?: string }[] = [];
  for (const topic of WEBHOOK_TOPICS) {
    if (existing.some((s) => s.topic === topic && s.uri === uri)) {
      results.push({ topic, status: "exists" });
      continue;
    }
    try {
      const r = await client.request<{ webhookSubscriptionCreate: { webhookSubscription: Sub | null; userErrors: { field: string[] | null; message: string }[] } }>(Q.WEBHOOK_CREATE_MUTATION, {
        topic,
        sub: { uri, format: "JSON" },
      });
      const errs = r.webhookSubscriptionCreate.userErrors;
      if (errs.length) results.push({ topic, status: "failed", error: errs.map((e) => e.message).join("; ") });
      else results.push({ topic, status: "created" });
    } catch (err) {
      results.push({ topic, status: "failed", error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { uri, results };
}

/** Removes this ERP's subscriptions (e.g. when moving to a new domain). */
export async function removeWebhooks() {
  const client = await requireShopifyClient();
  const uri = webhookEndpoint();
  const subs = (await listWebhooks(client)).filter((s) => s.uri === uri);
  for (const s of subs) await client.request(Q.WEBHOOK_DELETE_MUTATION, { id: s.id });
  return subs.length;
}

/* ───────────── Event storage & processing ───────────── */

export async function storeWebhook(input: { deliveryId: string; topic: string; shopDomain: string | null; payload: unknown }) {
  const payload = input.payload as Record<string, unknown>;
  const resourceId = gidFor(input.topic, payload);
  const [row] = await db()
    .insert(schema.webhookEvents)
    .values({ provider: "shopify", deliveryId: input.deliveryId, topic: input.topic, shopDomain: input.shopDomain, resourceId, payload: payload as object })
    .onConflictDoNothing({ target: [schema.webhookEvents.provider, schema.webhookEvents.deliveryId] })
    .returning({ id: schema.webhookEvents.id });
  return row?.id ?? null; // null = duplicate delivery
}

/** Maps a REST-style webhook payload to the GID of the record to re-read. */
export function gidFor(topic: string, p: Record<string, unknown>): string | null {
  const t = topic.toLowerCase();
  const num = (v: unknown) => (typeof v === "number" || typeof v === "string" ? String(v) : null);
  if (p.admin_graphql_api_id && typeof p.admin_graphql_api_id === "string" && !t.startsWith("refunds/") && !t.startsWith("fulfillments/") && !t.startsWith("order_transactions/")) {
    return p.admin_graphql_api_id;
  }
  if (t.startsWith("products/")) return num(p.id) ? `gid://shopify/Product/${num(p.id)}` : null;
  if (t.startsWith("orders/")) return num(p.id) ? `gid://shopify/Order/${num(p.id)}` : null;
  if (t.startsWith("refunds/") || t.startsWith("fulfillments/") || t.startsWith("order_transactions/")) return num(p.order_id) ? `gid://shopify/Order/${num(p.order_id)}` : null;
  if (t.startsWith("customers/")) return num(p.id) ? `gid://shopify/Customer/${num(p.id)}` : null;
  if (t === "inventory_levels/update") return num(p.inventory_item_id) ? `gid://shopify/InventoryItem/${num(p.inventory_item_id)}` : null;
  if (t === "inventory_items/update") return num(p.id) ? `gid://shopify/InventoryItem/${num(p.id)}` : null;
  return null;
}

export async function processWebhookEvent(id: number) {
  const [ev] = await db().select().from(schema.webhookEvents).where(eq(schema.webhookEvents.id, id)).limit(1);
  if (!ev || ev.status === "processed" || ev.status === "ignored") return;
  // Claim the event so two processes do not handle it at once.
  const claimed = await db()
    .update(schema.webhookEvents)
    .set({ attempts: ev.attempts + 1 })
    .where(and(eq(schema.webhookEvents.id, id), eq(schema.webhookEvents.attempts, ev.attempts)))
    .returning({ id: schema.webhookEvents.id });
  if (!claimed.length) return;

  const t = ev.topic.toLowerCase();
  try {
    const gid = ev.resourceId;
    if (t === "app/uninstalled") {
      logger.warn("shopify.app_uninstalled", { shop: ev.shopDomain });
    } else if (!gid) {
      await db().update(schema.webhookEvents).set({ status: "ignored", processedAt: new Date(), error: "No record id in payload" }).where(eq(schema.webhookEvents.id, id));
      return;
    } else if (t === "products/delete") await markProductDeleted(gid);
    else if (t.startsWith("products/")) await syncProductById(gid);
    else if (t.startsWith("orders/") || t.startsWith("refunds/") || t.startsWith("fulfillments/") || t.startsWith("order_transactions/")) await syncOrderById(gid);
    else if (t.startsWith("customers/")) await syncCustomerById(gid);
    else if (t.startsWith("inventory_")) await refreshInventoryItem(gid);
    else {
      await db().update(schema.webhookEvents).set({ status: "ignored", processedAt: new Date() }).where(eq(schema.webhookEvents.id, id));
      return;
    }
    await db().update(schema.webhookEvents).set({ status: "processed", processedAt: new Date(), error: null }).where(eq(schema.webhookEvents.id, id));
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    logger.warn("shopify.webhook_failed", { id, topic: ev.topic, error: message });
    await db().update(schema.webhookEvents).set({ status: "failed", error: message.slice(0, 2000) }).where(eq(schema.webhookEvents.id, id));
  }
}

/** Worker sweep: pending events older than 30 s (the web process normally handles them first) and failed ones with < 8 attempts. */
export async function processPendingWebhooks(limit = 50) {
  const cutoff = new Date(Date.now() - 30_000);
  const rows = await db()
    .select({ id: schema.webhookEvents.id })
    .from(schema.webhookEvents)
    .where(
      and(
        eq(schema.webhookEvents.provider, "shopify"),
        or(and(eq(schema.webhookEvents.status, "pending"), lt(schema.webhookEvents.receivedAt, cutoff)), and(eq(schema.webhookEvents.status, "failed"), lt(schema.webhookEvents.attempts, 8))),
      ),
    )
    .orderBy(asc(schema.webhookEvents.receivedAt))
    .limit(limit);
  for (const r of rows) await processWebhookEvent(r.id);
  return rows.length;
}

/** Housekeeping: drop processed events after 30 days (failed ones are kept for inspection). */
export async function purgeOldWebhooks() {
  await db()
    .delete(schema.webhookEvents)
    .where(and(inArray(schema.webhookEvents.status, ["processed", "ignored"]), sql`${schema.webhookEvents.receivedAt} < now() - interval '30 days'`));
}
