/**
 * Sync bookkeeping: every import run is a row in sync_runs, every record that fails is a row in
 * sync_errors (with its payload, so it can be inspected and retried), and sync_state keeps the
 * high-water mark used for incremental imports.
 */
import { and, eq, isNull } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { notify } from "@/lib/notifications";

export type Provider = "shopify" | "buffer";
export type Trigger = "schedule" | "webhook" | "manual" | "initial";

export class SyncRun {
  processed = 0;
  created = 0;
  updated = 0;
  failed = 0;
  details: Record<string, unknown> = {};

  private constructor(
    public id: number,
    public provider: Provider,
    public resource: string,
  ) {}

  static async start(provider: Provider, resource: string, trigger: Trigger, userId?: string | null) {
    const [row] = await db()
      .insert(schema.syncRuns)
      .values({ provider, resource, trigger, triggeredBy: userId ?? null })
      .returning({ id: schema.syncRuns.id });
    await db()
      .insert(schema.syncState)
      .values({ provider, resource, lastAttemptAt: new Date() })
      .onConflictDoUpdate({ target: [schema.syncState.provider, schema.syncState.resource], set: { lastAttemptAt: new Date(), updatedAt: new Date() } });
    return new SyncRun(row.id, provider, resource);
  }

  async recordError(externalId: string | null, error: unknown, payload?: unknown) {
    this.failed++;
    const message = error instanceof Error ? error.message : String(error);
    logger.warn("sync.record_failed", { provider: this.provider, resource: this.resource, externalId, error: message });
    await db()
      .insert(schema.syncErrors)
      .values({
        syncRunId: this.id,
        provider: this.provider,
        resource: this.resource,
        externalId,
        error: message.slice(0, 2000),
        payload: payload === undefined ? null : (JSON.parse(JSON.stringify(payload)) as object),
      });
  }

  /** Marks earlier open errors for this record as resolved once it imports successfully. */
  async resolveErrors(externalId: string) {
    await db()
      .update(schema.syncErrors)
      .set({ resolvedAt: new Date() })
      .where(and(eq(schema.syncErrors.provider, this.provider), eq(schema.syncErrors.externalId, externalId), isNull(schema.syncErrors.resolvedAt)));
  }

  async finish(opts: { watermark?: Date | null; error?: unknown } = {}) {
    const status = opts.error ? "failed" : this.failed > 0 ? "partial" : "success";
    const errorText = opts.error ? (opts.error instanceof Error ? opts.error.message : String(opts.error)) : null;
    await db()
      .update(schema.syncRuns)
      .set({
        status,
        finishedAt: new Date(),
        recordsProcessed: this.processed,
        recordsCreated: this.created,
        recordsUpdated: this.updated,
        recordsFailed: this.failed,
        error: errorText?.slice(0, 2000) ?? null,
        details: this.details,
      })
      .where(eq(schema.syncRuns.id, this.id));

    const set: Partial<typeof schema.syncState.$inferInsert> = { updatedAt: new Date() };
    // Records are processed in ascending updated_at order, so a watermark reached before a failure is safe to keep.
    if (opts.watermark) set.watermark = opts.watermark;
    if (status !== "failed") {
      set.lastSuccessAt = new Date();
      set.lastError = null;
    } else {
      set.lastError = errorText?.slice(0, 2000) ?? "Unknown error";
    }
    await db()
      .update(schema.syncState)
      .set(set)
      .where(and(eq(schema.syncState.provider, this.provider), eq(schema.syncState.resource, this.resource)));

    if (status === "failed") {
      logger.error("sync.run_failed", { provider: this.provider, resource: this.resource, error: errorText });
      const today = new Date().toISOString().slice(0, 10);
      await notify({
        type: "sync_failure",
        severity: "critical",
        title: `${this.provider === "shopify" ? "Shopify" : "Buffer"} ${this.resource} sync failed`,
        body: errorText ?? undefined,
        entityType: "sync_run",
        entityId: String(this.id),
        permission: "sync.view",
        dedupeKey: `sync_failure:${this.provider}:${this.resource}:${today}`,
      });
    }
    return status;
  }
}

export async function getWatermark(provider: Provider, resource: string): Promise<Date | null> {
  const [row] = await db()
    .select({ watermark: schema.syncState.watermark })
    .from(schema.syncState)
    .where(and(eq(schema.syncState.provider, provider), eq(schema.syncState.resource, resource)))
    .limit(1);
  return row?.watermark ?? null;
}

export async function resetWatermark(provider: Provider, resource: string) {
  await db()
    .update(schema.syncState)
    .set({ watermark: null, updatedAt: new Date() })
    .where(and(eq(schema.syncState.provider, provider), eq(schema.syncState.resource, resource)));
}

/** Postgres advisory lock so two processes never run the same sync concurrently. */
export async function withSyncLock<T>(key: string, fn: () => Promise<T>): Promise<T | "locked"> {
  const client = await (await import("@/lib/db")).pool().connect();
  try {
    const res = await client.query<{ ok: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS ok", [`jm-sync:${key}`]);
    if (!res.rows[0].ok) return "locked";
    try {
      return await fn();
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [`jm-sync:${key}`]);
    }
  } finally {
    client.release();
  }
}

export const isoMinus = (d: Date, minutes: number) => new Date(d.getTime() - minutes * 60_000);
