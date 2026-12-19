/** Stored report runs for the Reports screens (data JSON is loaded only for a single run). */
import { desc, eq, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import type { ReportType } from "./build";

export async function listReportRuns(opts: { type?: string; page?: number; pageSize?: number } = {}) {
  const pageSize = opts.pageSize ?? 25;
  const page = Math.max(1, opts.page ?? 1);
  const where = opts.type && ["daily", "weekly", "monthly", "custom"].includes(opts.type) ? eq(schema.reportRuns.reportType, opts.type as ReportType) : undefined;
  const [rows, [{ total }]] = await Promise.all([
    db()
      .select({
        id: schema.reportRuns.id,
        type: schema.reportRuns.reportType,
        start: schema.reportRuns.periodStart,
        end: schema.reportRuns.periodEnd,
        status: schema.reportRuns.status,
        error: schema.reportRuns.error,
        emailedTo: schema.reportRuns.emailedTo,
        createdAt: schema.reportRuns.createdAt,
        user: schema.users.name,
      })
      .from(schema.reportRuns)
      .leftJoin(schema.users, eq(schema.users.id, schema.reportRuns.generatedBy))
      .where(where)
      .orderBy(desc(schema.reportRuns.createdAt))
      .limit(pageSize)
      .offset((page - 1) * pageSize),
    db().select({ total: sql<number>`count(*)::int` }).from(schema.reportRuns).where(where),
  ]);
  return { rows, total: Number(total), page, pageSize };
}

export async function getReportRun(id: string) {
  const [r] = await db()
    .select({ run: schema.reportRuns, user: schema.users.name })
    .from(schema.reportRuns)
    .leftJoin(schema.users, eq(schema.users.id, schema.reportRuns.generatedBy))
    .where(eq(schema.reportRuns.id, id));
  return r ? { ...r.run, user: r.user } : null;
}

export async function latestRunsByType() {
  const rows = await db().execute(sql`
    SELECT DISTINCT ON (report_type) id, report_type, period_start, period_end, status, emailed_to, created_at
    FROM report_runs ORDER BY report_type, created_at DESC
  `);
  return Object.fromEntries(
    (rows.rows as Record<string, unknown>[]).map((r) => [
      r.report_type as string,
      { id: r.id as string, start: r.period_start as string, end: r.period_end as string, status: r.status as string, emailedTo: (r.emailed_to as string[] | null) ?? null, createdAt: r.created_at as string },
    ]),
  ) as Partial<Record<ReportType, { id: string; start: string; end: string; status: string; emailedTo: string[] | null; createdAt: string }>>;
}
