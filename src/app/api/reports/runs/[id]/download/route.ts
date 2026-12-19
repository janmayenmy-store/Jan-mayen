import { z } from "zod";
import { eq } from "drizzle-orm";
import { route, zFormat, zUuid, documentResponse, notFound } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import type { ReportDoc } from "@/lib/export";
import { buildBusinessReport, type ReportType } from "@/lib/services/reports/build";

/**
 * Downloads a stored report run. Stored runs include financial sections, so users without
 * reports.financial get the same report rebuilt without them.
 */
export const GET = route({ permission: "reports.view", query: z.object({ format: zFormat.default("pdf"), sheet: z.string().optional() }) }, async ({ user, params, query }) => {
  const [run] = await db().select().from(schema.reportRuns).where(eq(schema.reportRuns.id, zUuid.parse(params.id)));
  if (!run || run.status !== "ready" || !run.data) throw notFound("Report");
  const period = { start: run.periodStart, end: run.periodEnd };
  const doc = can(user.role, "reports.financial") ? (run.data as ReportDoc) : await buildBusinessReport(run.reportType as ReportType, period, { financials: false });
  return documentResponse(doc, query.format, `jan-mayen-${run.reportType}-report-${run.periodStart}-to-${run.periodEnd}`, query.sheet);
});
