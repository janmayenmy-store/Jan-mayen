import { z } from "zod";
import { documentResponse, route, zFormat, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/rbac";
import { runSchedule, SCHEDULES, type ScheduleType } from "@/lib/services/payroll/documents";

export const GET = route(
  { permission: "payroll.view", query: z.object({ type: z.enum(Object.keys(SCHEDULES) as [ScheduleType, ...ScheduleType[]]), format: zFormat.default("xlsx") }) },
  async ({ params, query, user, client }) => {
    const id = zUuid.parse(params.id);
    const reveal = can(user.role, "hr.pii");
    const doc = await runSchedule(id, query.type, reveal, query.format);
    await audit({ userId: user.id, action: "payroll.export", entityType: "payroll_run", entityId: id, summary: `${SCHEDULES[query.type].label} (${query.format}${SCHEDULES[query.type].needsIds ? `, identifiers ${reveal ? "shown" : "masked"}` : ""})`, ...client });
    return documentResponse(doc, query.format, doc.title);
  },
);
