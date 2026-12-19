import { z } from "zod";
import { route, zDate, zFormat, documentResponse, badRequest } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { buildBusinessReport } from "@/lib/services/reports/build";
import { audit } from "@/lib/audit";

/** Builds a business report for any period on demand (not stored). Financial sections need reports.financial. */
export const GET = route(
  {
    permission: "reports.view",
    query: z.object({ type: z.enum(["daily", "weekly", "monthly", "custom"]).default("custom"), from: zDate, to: zDate, format: zFormat.default("pdf"), sheet: z.string().optional() }),
  },
  async ({ user, query, client }) => {
    if (query.from > query.to) throw badRequest("The start date must be on or before the end date");
    const period = { start: query.from, end: query.to };
    const doc = await buildBusinessReport(query.type, period, { financials: can(user.role, "reports.financial") });
    await audit({ userId: user.id, action: "report.download", entityType: "report", summary: `${query.type} ${query.from}–${query.to} (${query.format})`, ip: client.ip, userAgent: client.userAgent });
    return documentResponse(doc, query.format, `jan-mayen-${query.type}-report-${query.from}-to-${query.to}`, query.sheet);
  },
);
