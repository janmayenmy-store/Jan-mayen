import { z } from "zod";
import { route, zDate, badRequest } from "@/lib/api";
import { defaultPeriod, generateReport } from "@/lib/services/reports/scheduled";
import { audit } from "@/lib/audit";

/** Generates (or regenerates) and stores a report run, optionally emailing it to the configured recipients. */
export const POST = route(
  {
    permission: "reports.generate",
    auditorSafe: true,
    body: z.object({ type: z.enum(["daily", "weekly", "monthly", "custom"]), from: zDate.optional(), to: zDate.optional(), email: z.boolean().default(false) }),
  },
  async ({ user, body, client }) => {
    let period: { start: string; end: string };
    if (body.from && body.to) period = { start: body.from, end: body.to };
    else if (body.type === "custom") throw badRequest("Choose a start and end date for a custom report");
    else period = defaultPeriod(body.type);
    if (period.start > period.end) throw badRequest("The start date must be on or before the end date");
    const { id } = await generateReport(body.type, period, { email: body.email, userId: user.id });
    await audit({ userId: user.id, action: "report.generate", entityType: "report_run", entityId: id, summary: `${body.type} ${period.start}–${period.end}`, ip: client.ip, userAgent: client.userAgent });
    return { id, message: body.email ? "Report generated and emailed where email is configured." : "Report generated." };
  },
);
