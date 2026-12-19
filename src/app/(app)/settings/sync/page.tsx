import { and, desc, eq, isNull, sql } from "drizzle-orm";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, EmptyState, Notice, Pagination, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { credentialMetadata } from "@/lib/integrations/credentials";
import { workerAlive } from "@/lib/jobs/dispatch";
import { pageNumber, readParams, type SearchParams } from "@/lib/page";

export const metadata = { title: "Sync" };

const STATUS_TONE = { success: "positive", partial: "caution", failed: "negative", running: "info" } as const;
const PAGE = 25;

export default async function SyncPage({ searchParams }: { searchParams: SearchParams }) {
  const user = await requireUser("sync.view");
  const params = await readParams(searchParams);
  const page = pageNumber(params);
  const canRun = can(user.role, "sync.run");
  const [creds, worker, states, runs, [{ total }], errors] = await Promise.all([
    credentialMetadata(),
    workerAlive(),
    db().select().from(schema.syncState).where(sql`${schema.syncState.provider} <> 'system'`).orderBy(schema.syncState.provider, schema.syncState.resource),
    db().select().from(schema.syncRuns).orderBy(desc(schema.syncRuns.startedAt)).limit(PAGE).offset((page - 1) * PAGE),
    db().select({ total: sql<number>`count(*)::int` }).from(schema.syncRuns),
    db().select().from(schema.syncErrors).where(isNull(schema.syncErrors.resolvedAt)).orderBy(desc(schema.syncErrors.createdAt)).limit(50),
  ]);
  const [pendingWebhooks] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.webhookEvents)
    .where(and(eq(schema.webhookEvents.status, "pending")));

  return (
    <div className="space-y-5">
      {!worker.alive && (
        <Notice tone="caution" title="Background worker not detected">
          Scheduled syncs, webhook processing and automated reports run in the worker process{worker.lastSeenAt ? ` (last seen ${formatDateTime(worker.lastSeenAt)})` : ""}. Start it with
          <span className="font-mono"> npm run worker</span> or the worker container. Manual syncs below still run in the web server.
        </Notice>
      )}

      <div className="grid gap-4 md:grid-cols-2">
        {(["shopify", "buffer"] as const).map((p) => (
          <Card key={p}>
            <CardHeader
              title={p === "shopify" ? "Shopify" : "Buffer"}
              description={creds[p] ? "Connected" : "Not connected"}
              actions={
                canRun && creds[p] ? (
                  <div className="flex flex-wrap gap-2">
                    <ActionButton url={`/api/sync/${p}`} body={{}} size="sm" variant="primary">
                      Sync now
                    </ActionButton>
                    <ActionButton url={`/api/sync/${p}`} body={{ full: true }} size="sm" confirm="Run a full re-sync? This reads every record again and can take a while for large stores.">
                      Full re-sync
                    </ActionButton>
                  </div>
                ) : null
              }
            />
            <CardBody className="p-0">
              <Table>
                <thead>
                  <tr>
                    <th>Dataset</th>
                    <th>Last success</th>
                    <th>Last error</th>
                  </tr>
                </thead>
                <tbody>
                  {states.filter((s) => s.provider === p).length === 0 ? (
                    <tr>
                      <td colSpan={3} className="text-mist">
                        Not synced yet.
                      </td>
                    </tr>
                  ) : (
                    states
                      .filter((s) => s.provider === p)
                      .map((s) => (
                        <tr key={s.resource}>
                          <td className="capitalize">{s.resource.replace(/_/g, " ")}</td>
                          <td>{formatDateTime(s.lastSuccessAt)}</td>
                          <td className="max-w-[260px] truncate text-negative" title={s.lastError ?? ""}>
                            {s.lastError ?? ""}
                          </td>
                        </tr>
                      ))
                  )}
                </tbody>
              </Table>
            </CardBody>
          </Card>
        ))}
      </div>
      {pendingWebhooks.n > 0 && <p className="text-[12.5px] text-graphite">{pendingWebhooks.n} webhook deliveries are waiting to be processed.</p>}

      <Card>
        <CardHeader title="Records that failed to sync" description="Each failure is kept until the record syncs successfully. Retrying re-reads the record from Shopify." />
        <CardBody className="p-0">
          {errors.length === 0 ? (
            <EmptyState title="No open sync errors" />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>When</th>
                  <th>Source</th>
                  <th>Record</th>
                  <th>Error</th>
                  <th className="r">Retries</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {errors.map((e) => (
                  <tr key={e.id}>
                    <td className="whitespace-nowrap">{formatDateTime(e.createdAt)}</td>
                    <td className="capitalize">
                      {e.provider} · {e.resource}
                    </td>
                    <td className="font-mono text-[11.5px]">{e.externalId ?? "—"}</td>
                    <td className="max-w-md text-negative">{e.error}</td>
                    <td className="r">{e.retryCount}</td>
                    <td>
                      {canRun && e.provider === "shopify" && e.externalId && (
                        <ActionButton url={`/api/sync/errors/${e.id}/retry`} size="sm">
                          Retry
                        </ActionButton>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
        </CardBody>
      </Card>

      <Card>
        <CardHeader title="Sync log" description="Every scheduled, webhook and manual sync run." />
        <CardBody className="p-0">
          {runs.length === 0 ? (
            <EmptyState title="No sync runs yet" description={canRun ? "Connect an integration, then click Sync now." : undefined} />
          ) : (
            <Table>
              <thead>
                <tr>
                  <th>Started</th>
                  <th>Source</th>
                  <th>Trigger</th>
                  <th>Status</th>
                  <th className="r">Processed</th>
                  <th className="r">Created</th>
                  <th className="r">Updated</th>
                  <th className="r">Failed</th>
                  <th>Duration</th>
                </tr>
              </thead>
              <tbody>
                {runs.map((r) => (
                  <tr key={r.id}>
                    <td className="whitespace-nowrap">{formatDateTime(r.startedAt)}</td>
                    <td className="capitalize">
                      {r.provider} · {r.resource}
                    </td>
                    <td className="capitalize">{r.trigger}</td>
                    <td>
                      <Badge tone={STATUS_TONE[r.status]}>{r.status}</Badge>
                      {r.error && <div className="mt-1 max-w-xs text-[11.5px] text-negative">{r.error}</div>}
                    </td>
                    <td className="r">{r.recordsProcessed}</td>
                    <td className="r">{r.recordsCreated}</td>
                    <td className="r">{r.recordsUpdated}</td>
                    <td className="r">{r.recordsFailed}</td>
                    <td className="whitespace-nowrap">{r.finishedAt ? `${Math.max(1, Math.round((r.finishedAt.getTime() - r.startedAt.getTime()) / 1000))} s` : "running"}</td>
                  </tr>
                ))}
              </tbody>
            </Table>
          )}
          <Pagination base="/settings/sync" params={params} page={page} pageSize={PAGE} total={total} />
        </CardBody>
      </Card>
    </div>
  );
}
