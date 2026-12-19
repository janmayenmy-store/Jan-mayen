import { sql } from "drizzle-orm";
import { ActionButton } from "@/components/forms/action-button";
import { Badge, Card, CardBody, CardHeader, DefinitionList } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { can } from "@/lib/auth/rbac";
import { db } from "@/lib/db";
import { formatDateTime } from "@/lib/dates";
import { workerAlive } from "@/lib/jobs/dispatch";
import { emailConfigured } from "@/lib/email";

export const metadata = { title: "System" };

export default async function SystemPage() {
  const user = await requireUser("settings.view");
  const [worker, mail, [dbInfo], counts, [migrations]] = await Promise.all([
    workerAlive(),
    emailConfigured(),
    db()
      .execute(sql`SELECT version() AS version, pg_size_pretty(pg_database_size(current_database())) AS size, current_database() AS name`)
      .then((r) => r.rows as { version: string; size: string; name: string }[]),
    db()
      .execute(
        sql`SELECT (SELECT count(*) FROM products)::int AS products, (SELECT count(*) FROM variants)::int AS variants, (SELECT count(*) FROM orders)::int AS orders,
                   (SELECT count(*) FROM customers)::int AS customers, (SELECT count(*) FROM journal_entries)::int AS journal_entries, (SELECT count(*) FROM social_posts)::int AS social_posts,
                   (SELECT count(*) FROM audit_logs)::int AS audit_logs`,
      )
      .then((r) => r.rows[0] as Record<string, number>),
    db()
      .execute(sql`SELECT count(*)::int AS applied, max(created_at) AS last FROM drizzle.__drizzle_migrations`)
      .then((r) => r.rows as { applied: number; last: string | null }[])
      .catch(() => [{ applied: 0, last: null }]),
  ]);
  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <Card>
        <CardHeader title="Services" />
        <CardBody>
          <DefinitionList
            items={[
              { label: "Web application", value: <Badge tone="positive">Running</Badge> },
              { label: "Database", value: <Badge tone="positive">Connected</Badge> },
              { label: "Background worker", value: worker.alive ? <Badge tone="positive">Running</Badge> : <Badge tone="negative">Not detected{worker.lastSeenAt ? ` · last seen ${formatDateTime(worker.lastSeenAt)}` : ""}</Badge> },
              { label: "Email (SMTP)", value: mail ? <Badge tone="positive">Configured</Badge> : <Badge>Not configured</Badge> },
              { label: "Health check", value: <span className="font-mono">/api/health</span> },
            ]}
          />
          {can(user.role, "sync.run") && (
            <div className="mt-4">
              <ActionButton url="/api/sync/crm" body={{}} size="sm">
                Recalculate customer segments now
              </ActionButton>
            </div>
          )}
        </CardBody>
      </Card>
      <Card>
        <CardHeader title="Database" />
        <CardBody>
          <DefinitionList
            items={[
              { label: "Database", value: dbInfo.name },
              { label: "Size", value: dbInfo.size },
              { label: "PostgreSQL", value: dbInfo.version.split(" on ")[0] },
              { label: "Migrations applied", value: String(migrations.applied) },
              ...Object.entries(counts).map(([k, v]) => ({ label: k.replace(/_/g, " ").replace(/^./, (c) => c.toUpperCase()), value: v.toLocaleString("en-MY") })),
            ]}
          />
        </CardBody>
      </Card>
      <Card className="lg:col-span-2">
        <CardHeader title="Backups and recovery" />
        <CardBody className="space-y-2 text-[13px] text-graphite">
          <p>
            Back up the database daily with <span className="font-mono">scripts/backup.sh</span> (compressed <span className="font-mono">pg_dump</span>, kept for 30 days) and copy the files off the server. Restore with{" "}
            <span className="font-mono">scripts/restore.sh</span>; the steps are in <span className="font-mono">docs/OPERATIONS.md</span>.
          </p>
          <p>
            Keep <span className="font-mono">APP_ENCRYPTION_KEY</span> in a password manager: stored integration credentials cannot be decrypted without it. Shopify and Buffer data can always be re-synced; ledger entries, purchase
            documents, expenses and manual records exist only in this database.
          </p>
        </CardBody>
      </Card>
    </div>
  );
}
