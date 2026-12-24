/**
 * JAN MAYEN ERP — background worker.
 * Runs scheduled syncs, webhook retries, CRM refreshes, automated reports and housekeeping.
 * Start with `npm run worker` (production) or `npm run worker:dev`.
 */
import { and, eq, lt, sql } from "drizzle-orm";
import { closeDb, db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { getSettings } from "@/lib/settings";
import { getCredentials } from "@/lib/integrations/credentials";
import { runShopifySync } from "@/lib/integrations/shopify/sync";
import { processPendingWebhooks, purgeOldWebhooks } from "@/lib/integrations/shopify/webhooks";
import { pushMovementToShopify } from "@/lib/integrations/shopify/push";
import { purgeExpiredSessions } from "@/lib/auth/session-maintenance";
import { createBoss, ensureQueues, QUEUES, type BufferSyncJob, type EinvoiceStatusJob, type ReportJob, type ShopifySyncJob } from "@/lib/jobs/queue";
import { jobHandlers } from "@/lib/jobs/handlers";

const TZ = process.env.BUSINESS_TIMEZONE || "Asia/Kuala_Lumpur";

async function lastAttempt(provider: string, resource: string) {
  const [row] = await db()
    .select({ at: schema.syncState.lastAttemptAt })
    .from(schema.syncState)
    .where(and(eq(schema.syncState.provider, provider), eq(schema.syncState.resource, resource)))
    .limit(1);
  return row?.at ?? null;
}

/** Heartbeat read by Settings → Sync and the manual-sync API to know whether the worker is running. */
async function beat() {
  const now = new Date();
  await db()
    .insert(schema.syncState)
    .values({ provider: "system", resource: "worker", lastSuccessAt: now, lastAttemptAt: now })
    .onConflictDoUpdate({ target: [schema.syncState.provider, schema.syncState.resource], set: { lastSuccessAt: now, lastAttemptAt: now } });
}

async function main() {
  const boss = createBoss("worker");
  await boss.start();
  await ensureQueues(boss);
  logger.info("worker.started", { tz: TZ });
  await beat();

  // Schedules (cron in business time zone)
  await boss.schedule(QUEUES.schedulerTick, "*/5 * * * *", {}, { tz: TZ });
  await boss.schedule(QUEUES.webhooks, "* * * * *", {}, { tz: TZ });
  await boss.schedule(QUEUES.crmRefresh, "15 3 * * *", {}, { tz: TZ });
  await boss.schedule(QUEUES.maintenance, "45 3 * * *", {}, { tz: TZ });
  await boss.schedule(QUEUES.einvoiceStatus, "*/2 * * * *", {} satisfies EinvoiceStatusJob, { tz: TZ, key: "submissions" });
  await boss.schedule(QUEUES.einvoiceStatus, "23 * * * *", { documents: true } satisfies EinvoiceStatusJob, { tz: TZ, key: "documents" });
  await boss.schedule(QUEUES.report, "0 7 * * *", { type: "daily", email: true } satisfies ReportJob, { tz: TZ, key: "daily" });
  await boss.schedule(QUEUES.report, "30 7 * * 1", { type: "weekly", email: true } satisfies ReportJob, { tz: TZ, key: "weekly" });
  await boss.schedule(QUEUES.report, "0 8 1 * *", { type: "monthly", email: true } satisfies ReportJob, { tz: TZ, key: "monthly" });

  // Scheduler tick: start incremental syncs when their interval has elapsed; nightly full catalogue + stock reconcile.
  await boss.work(QUEUES.schedulerTick, async () => {
    const sync = await getSettings("sync");
    if (await getCredentials("shopify")) {
      const last = await lastAttempt("shopify", "orders");
      if (!last || Date.now() - last.getTime() >= sync.shopifyIntervalMinutes * 60_000 - 30_000) {
        await boss.send(QUEUES.shopifySync, { trigger: "schedule" } satisfies ShopifySyncJob);
      }
      const hour = Number(new Intl.DateTimeFormat("en-GB", { timeZone: TZ, hour: "2-digit", hour12: false }).format(new Date()));
      const lastFull = await lastAttempt("shopify", "products_full");
      if (hour === 2 && (!lastFull || Date.now() - lastFull.getTime() > 20 * 3600_000)) {
        await db()
          .insert(schema.syncState)
          .values({ provider: "shopify", resource: "products_full", lastAttemptAt: new Date() })
          .onConflictDoUpdate({ target: [schema.syncState.provider, schema.syncState.resource], set: { lastAttemptAt: new Date() } });
        await boss.send(QUEUES.shopifySync, { trigger: "schedule", full: true, resources: ["products", "inventory"] } satisfies ShopifySyncJob, { singletonKey: "nightly" });
      }
    }
    if (await getCredentials("buffer")) {
      const last = await lastAttempt("buffer", "posts");
      if (!last || Date.now() - last.getTime() >= sync.bufferIntervalMinutes * 60_000 - 30_000) {
        await boss.send(QUEUES.bufferSync, { trigger: "schedule" } satisfies BufferSyncJob);
      }
    }
  });

  await boss.work<ShopifySyncJob>(QUEUES.shopifySync, { batchSize: 1 }, async ([job]) => {
    logger.info("worker.shopify_sync.start", { id: job.id, ...job.data });
    const res = await runShopifySync({ resources: job.data.resources, trigger: job.data.trigger, userId: job.data.userId, full: job.data.full });
    logger.info("worker.shopify_sync.done", { id: job.id, res });
    return res;
  });

  await boss.work(QUEUES.webhooks, async () => {
    await beat();
    await processPendingWebhooks();
  });

  await boss.work<{ movementId: number }>(QUEUES.stockPush, async ([job]) => {
    await pushMovementToShopify(job.data.movementId);
  });

  await boss.work(QUEUES.maintenance, async () => {
    await purgeExpiredSessions();
    await purgeOldWebhooks();
    await db().delete(schema.loginAttempts).where(lt(schema.loginAttempts.createdAt, new Date(Date.now() - 90 * 86_400_000)));
    await db().delete(schema.notifications).where(sql`${schema.notifications.createdAt} < now() - interval '180 days'`);
    await jobHandlers.maintenance?.();
    logger.info("worker.maintenance.done");
  });

  await boss.work<BufferSyncJob>(QUEUES.bufferSync, { batchSize: 1 }, async ([job]) => {
    if (!jobHandlers.bufferSync) return;
    await jobHandlers.bufferSync(job.data);
  });

  await boss.work(QUEUES.crmRefresh, async () => {
    await jobHandlers.crmRefresh?.();
  });

  await boss.work<EinvoiceStatusJob>(QUEUES.einvoiceStatus, { batchSize: 1 }, async ([job]) => {
    await jobHandlers.einvoiceStatus?.(job.data ?? {});
  });

  await boss.work<ReportJob>(QUEUES.report, { batchSize: 1 }, async ([job]) => {
    await jobHandlers.report?.(job.data);
  });

  const shutdown = async (signal: string) => {
    logger.info("worker.stopping", { signal });
    await boss.stop({ graceful: true, timeout: 30_000 });
    await closeDb();
    process.exit(0);
  };
  process.on("SIGTERM", () => void shutdown("SIGTERM"));
  process.on("SIGINT", () => void shutdown("SIGINT"));
}

main().catch((err) => {
  logger.error("worker.crashed", { error: err instanceof Error ? err.stack : String(err) });
  process.exit(1);
});
