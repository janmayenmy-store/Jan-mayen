import { and, desc, eq, gte, ilike, lte, or, sql, type SQL } from "drizzle-orm";
import { SearchBox } from "@/components/forms/filters";
import { Card, CardBody, EmptyState, Pagination, Table } from "@/components/ui";
import { requireUser } from "@/lib/auth/session";
import { db, schema } from "@/lib/db";
import { addDays, formatDateTime, startOfLocalDay } from "@/lib/dates";
import { likeTerm, pageNumber, readParams, type SearchParams } from "@/lib/page";

export const metadata = { title: "Audit log" };
const PAGE = 50;

function brief(v: unknown) {
  if (v === null || v === undefined) return "";
  const s = JSON.stringify(v);
  return s.length > 220 ? `${s.slice(0, 217)}…` : s;
}

export default async function AuditPage({ searchParams }: { searchParams: SearchParams }) {
  await requireUser("audit.view");
  const params = await readParams(searchParams);
  const page = pageNumber(params);
  const where: SQL[] = [];
  if (params.q) {
    const t = likeTerm(params.q);
    where.push(or(ilike(schema.auditLogs.action, t), ilike(schema.auditLogs.entityType, t), ilike(schema.auditLogs.entityId, t), ilike(schema.auditLogs.summary, t), ilike(schema.users.email, t))!);
  }
  if (params.from && /^\d{4}-\d{2}-\d{2}$/.test(params.from)) where.push(gte(schema.auditLogs.createdAt, startOfLocalDay(params.from)));
  if (params.to && /^\d{4}-\d{2}-\d{2}$/.test(params.to)) where.push(lte(schema.auditLogs.createdAt, startOfLocalDay(addDays(params.to, 1))));
  const cond = where.length ? and(...where) : undefined;
  const [rows, [{ total }]] = await Promise.all([
    db()
      .select({ log: schema.auditLogs, email: schema.users.email, name: schema.users.name })
      .from(schema.auditLogs)
      .leftJoin(schema.users, eq(schema.users.id, schema.auditLogs.userId))
      .where(cond)
      .orderBy(desc(schema.auditLogs.createdAt))
      .limit(PAGE)
      .offset((page - 1) * PAGE),
    db().select({ total: sql<number>`count(*)::int` }).from(schema.auditLogs).leftJoin(schema.users, eq(schema.users.id, schema.auditLogs.userId)).where(cond),
  ]);
  return (
    <Card>
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line px-5 py-4">
        <p className="text-[12.5px] text-graphite">Every change made in the ERP, sign-in and integration action. The log is append-only: the database rejects edits and deletions.</p>
        <SearchBox basePath="/settings/audit" params={params} placeholder="Action, record or user" />
      </div>
      <CardBody className="p-0">
        {rows.length === 0 ? (
          <EmptyState title="No audit entries match" />
        ) : (
          <Table>
            <thead>
              <tr>
                <th>When</th>
                <th>User</th>
                <th>Action</th>
                <th>Record</th>
                <th>Details</th>
                <th>IP</th>
              </tr>
            </thead>
            <tbody>
              {rows.map(({ log, email, name }) => (
                <tr key={log.id}>
                  <td className="whitespace-nowrap">{formatDateTime(log.createdAt)}</td>
                  <td className="whitespace-nowrap">{name ? `${name}` : <span className="text-mist">System</span>}{email && <div className="text-[11px] text-mist">{email}</div>}</td>
                  <td className="font-mono text-[11.5px]">{log.action}</td>
                  <td className="text-[12px]">
                    {log.entityType}
                    {log.entityId && <div className="font-mono text-[11px] text-mist">{log.entityId}</div>}
                  </td>
                  <td className="max-w-md text-[11.5px] text-graphite">
                    {log.summary && <div>{log.summary}</div>}
                    {log.after !== null && <div className="break-all font-mono">{brief(log.after)}</div>}
                  </td>
                  <td className="whitespace-nowrap text-[11.5px] text-mist">{log.ip ?? ""}</td>
                </tr>
              ))}
            </tbody>
          </Table>
        )}
        <Pagination base="/settings/audit" params={params} page={page} pageSize={PAGE} total={total} />
      </CardBody>
    </Card>
  );
}
