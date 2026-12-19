import { z } from "zod";
import { badRequest, documentResponse, route, zFormat, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/rbac";
import { cp8dData, eaStatement } from "@/lib/services/payroll/documents";

export const GET = route(
  { permission: "payroll.view", query: z.object({ year: z.coerce.number().int().min(2020).max(2100), type: z.enum(["ea", "cp8d"]), employeeId: zUuid.optional(), format: zFormat.default("pdf") }) },
  async ({ query, user, client }) => {
    const reveal = can(user.role, "hr.pii");
    if (query.type === "ea" && !query.employeeId) throw badRequest("Choose an employee");
    const doc = query.type === "ea" ? await eaStatement(query.year, query.employeeId!, reveal) : await cp8dData(query.year, reveal);
    await audit({ userId: user.id, action: "payroll.year_end.export", entityType: "payroll", summary: `${doc.title} (${query.format})`, ...client });
    return documentResponse(doc, query.format, doc.title);
  },
);
