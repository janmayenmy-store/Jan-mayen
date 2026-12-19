/**
 * Automated reports: daily (yesterday), weekly (last Monday–Sunday) and monthly (previous month).
 * Each run is stored in report_runs (one row per type and period, so a retry never duplicates) and,
 * when email is configured and recipients are set, sent as PDF + Excel attachments.
 */
import { and, eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { addDays, formatPeriod, localDate, monthPeriod, weekPeriodEndingYesterday, type Period } from "@/lib/dates";
import { emailConfigured, sendEmail } from "@/lib/email";
import { toPdf, toXlsx, type ReportDoc } from "@/lib/export";
import { logger } from "@/lib/logger";
import { getSettings } from "@/lib/settings";
import type { ReportJob } from "@/lib/jobs/queue";
import { buildBusinessReport, type ReportType } from "./build";

export function defaultPeriod(type: "daily" | "weekly" | "monthly", today = localDate()): Period {
  if (type === "daily") {
    const y = addDays(today, -1);
    return { start: y, end: y };
  }
  if (type === "weekly") return weekPeriodEndingYesterday(today);
  const [y, m] = today.split("-").map(Number);
  return m === 1 ? monthPeriod(y - 1, 12) : monthPeriod(y, m - 1);
}

export async function generateReport(type: ReportType, period: Period, opts: { email?: boolean; userId?: string | null } = {}) {
  const existing = await db()
    .select()
    .from(schema.reportRuns)
    .where(and(eq(schema.reportRuns.reportType, type), eq(schema.reportRuns.periodStart, period.start), eq(schema.reportRuns.periodEnd, period.end)))
    .limit(1);
  const runId = existing[0]
    ? existing[0].id
    : (
        await db()
          .insert(schema.reportRuns)
          .values({ reportType: type, periodStart: period.start, periodEnd: period.end, status: "generating", generatedBy: opts.userId ?? null })
          .returning({ id: schema.reportRuns.id })
      )[0].id;
  await db().update(schema.reportRuns).set({ status: "generating", error: null }).where(eq(schema.reportRuns.id, runId));

  try {
    const doc = await buildBusinessReport(type, period);
    let emailedTo: string[] | null = existing[0]?.emailedTo ?? null;
    if (opts.email) {
      const { recipients } = await getSettings("reports");
      if (recipients.length && (await emailConfigured())) {
        await emailReport(doc, recipients, `${type}-${period.start}`);
        emailedTo = recipients;
      }
    }
    await db().update(schema.reportRuns).set({ status: "ready", data: doc, emailedTo }).where(eq(schema.reportRuns.id, runId));
    return { id: runId, doc };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    await db().update(schema.reportRuns).set({ status: "failed", error: message.slice(0, 2000) }).where(eq(schema.reportRuns.id, runId));
    throw err;
  }
}

export async function emailReport(doc: ReportDoc, to: string[], fileBase: string) {
  const [pdf, xlsx] = await Promise.all([toPdf(doc), toXlsx(doc)]);
  const lines = doc.kpis.slice(0, 6).map((k) => `${k.label}: ${k.value === null ? "—" : k.format === "money" ? `RM ${k.value.toFixed(2)}` : k.format === "percent" ? `${(k.value * 100).toFixed(1)}%` : k.value}`);
  await sendEmail({
    to,
    subject: `JAN MAYEN — ${doc.title}`,
    text: [doc.title, "", ...lines, "", "The full report is attached (PDF and Excel).", "", ...doc.notes.map((n) => `Note: ${n}`)].join("\n"),
    attachments: [
      { filename: `jan-mayen-${fileBase}.pdf`, content: pdf, contentType: "application/pdf" },
      { filename: `jan-mayen-${fileBase}.xlsx`, content: xlsx, contentType: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet" },
    ],
  });
}

/** Worker entry point (pg-boss "report-generate" queue). */
export async function generateScheduledReport(job: ReportJob) {
  const s = await getSettings("reports");
  const enabled = { daily: s.dailyEnabled, weekly: s.weeklyEnabled, monthly: s.monthlyEnabled }[job.type];
  const manual = Boolean(job.periodStart && job.periodEnd);
  if (!enabled && !manual) {
    logger.info("report.skipped_disabled", { type: job.type });
    return { skipped: true };
  }
  const period = manual ? { start: job.periodStart!, end: job.periodEnd! } : defaultPeriod(job.type);
  const res = await generateReport(job.type, period, { email: job.email ?? !manual, userId: job.userId });
  logger.info("report.generated", { type: job.type, period: formatPeriod(period), id: res.id });
  return { id: res.id };
}
