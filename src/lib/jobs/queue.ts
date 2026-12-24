/**
 * Background jobs on PostgreSQL (pg-boss) — no extra infrastructure needed.
 * The web process only enqueues; the worker process (src/worker) runs the jobs and the schedules.
 */
import { PgBoss } from "pg-boss";
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";

export const QUEUES = {
  shopifySync: "shopify-sync",
  bufferSync: "buffer-sync",
  webhooks: "webhooks-sweep",
  schedulerTick: "scheduler-tick",
  crmRefresh: "crm-refresh",
  report: "report-generate",
  maintenance: "maintenance",
  stockPush: "stock-push",
  einvoiceStatus: "einvoice-status",
} as const;
export type QueueName = (typeof QUEUES)[keyof typeof QUEUES];

export type ShopifySyncJob = { resources?: ("products" | "customers" | "orders" | "inventory")[]; full?: boolean; trigger: "schedule" | "manual" | "initial"; userId?: string | null };
export type BufferSyncJob = { full?: boolean; trigger: "schedule" | "manual" | "initial"; userId?: string | null };
export type EinvoiceStatusJob = { documents?: boolean };
export type ReportJob = { type: "daily" | "weekly" | "monthly"; periodStart?: string; periodEnd?: string; email?: boolean; userId?: string | null };

/** Queue policies: sync queues are "stately" — at most one queued and one running, so clicks and schedules never pile up. */
const QUEUE_OPTIONS: Record<QueueName, { policy: "standard" | "stately"; retryLimit: number; expireInSeconds: number }> = {
  "shopify-sync": { policy: "stately", retryLimit: 2, expireInSeconds: 6 * 3600 },
  "buffer-sync": { policy: "stately", retryLimit: 2, expireInSeconds: 3600 },
  "webhooks-sweep": { policy: "stately", retryLimit: 0, expireInSeconds: 900 },
  "scheduler-tick": { policy: "stately", retryLimit: 0, expireInSeconds: 600 },
  "crm-refresh": { policy: "stately", retryLimit: 1, expireInSeconds: 3600 },
  "report-generate": { policy: "standard", retryLimit: 2, expireInSeconds: 1800 },
  maintenance: { policy: "stately", retryLimit: 1, expireInSeconds: 3600 },
  "stock-push": { policy: "standard", retryLimit: 3, expireInSeconds: 600 },
  "einvoice-status": { policy: "stately", retryLimit: 0, expireInSeconds: 600 },
};

export function createBoss(role: "producer" | "worker", connectionString = env().DATABASE_URL) {
  const boss = new PgBoss({
    connectionString,
    schema: "pgboss",
    application_name: `jan-mayen-${role}`,
    max: role === "producer" ? 2 : 5,
    supervise: role === "worker",
    schedule: role === "worker",
  });
  boss.on("error", (err: unknown) => logger.error("jobs.error", { role, error: err instanceof Error ? err.message : String(err) }));
  return boss;
}

export async function ensureQueues(boss: PgBoss) {
  for (const [name, opts] of Object.entries(QUEUE_OPTIONS)) {
    const existing = await boss.getQueue(name);
    if (!existing) await boss.createQueue(name, opts);
  }
}

const g = globalThis as unknown as { __jmProducer?: Promise<PgBoss> };

async function producer(): Promise<PgBoss> {
  if (!g.__jmProducer) {
    g.__jmProducer = (async () => {
      const boss = createBoss("producer");
      await boss.start();
      await ensureQueues(boss);
      return boss;
    })().catch((err) => {
      g.__jmProducer = undefined;
      throw err;
    });
  }
  return g.__jmProducer;
}

/** Enqueue a job. Returns the job id, or null when an identical job is already queued (stately policy). */
export async function enqueue<T extends object>(queue: QueueName, data: T, opts: { singletonKey?: string; startAfter?: number } = {}) {
  const boss = await producer();
  return boss.send(queue, data, opts);
}

export async function queueStatus() {
  const boss = await producer();
  const out: Record<string, unknown> = {};
  for (const name of Object.values(QUEUES)) out[name] = await boss.getQueue(name);
  const instances = await boss.getInstances().catch(() => []);
  return { queues: out, instances };
}
