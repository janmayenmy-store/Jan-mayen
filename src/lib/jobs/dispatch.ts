/**
 * Starts background work from the web app: through the job queue when the worker is running, otherwise
 * directly in the web process after the response is sent (so a deployment without a worker still syncs).
 */
import { after } from "next/server";
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { logger } from "@/lib/logger";
import { enqueue, type QueueName } from "./queue";

export async function workerAlive(maxAgeMs = 3 * 60_000) {
  const [row] = await db()
    .select({ at: schema.syncState.lastSuccessAt })
    .from(schema.syncState)
    .where(and(eq(schema.syncState.provider, "system"), eq(schema.syncState.resource, "worker")));
  return { alive: !!row?.at && Date.now() - row.at.getTime() < maxAgeMs, lastSeenAt: row?.at ?? null };
}

export async function dispatch<T extends object>(queue: QueueName, data: T, inline: () => Promise<unknown>, opts: { singletonKey?: string } = {}) {
  const { alive } = await workerAlive();
  if (alive) {
    const id = await enqueue(queue, data, opts);
    return { mode: "queued" as const, jobId: id, alreadyQueued: id === null };
  }
  after(async () => {
    try {
      await inline();
    } catch (err) {
      logger.error("dispatch.inline_failed", { queue, error: err instanceof Error ? err.message : String(err) });
    }
  });
  return { mode: "inline" as const, jobId: null, alreadyQueued: false };
}
