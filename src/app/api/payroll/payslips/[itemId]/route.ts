import { eq } from "drizzle-orm";
import { fileResponse, HttpError, notFound, route, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/rbac";
import { db, schema } from "@/lib/db";
import { payslipPdf } from "@/lib/services/payroll/documents";

/** Payroll staff can download any payslip; everyone else only their own, and only once the run is approved. */
export const GET = route({ permission: "self.service" }, async ({ params, user, client }) => {
  const itemId = zUuid.parse(params.itemId);
  const [row] = await db()
    .select({ userId: schema.employees.userId, status: schema.payrollRuns.status })
    .from(schema.payrollItems)
    .innerJoin(schema.employees, eq(schema.employees.id, schema.payrollItems.employeeId))
    .innerJoin(schema.payrollRuns, eq(schema.payrollRuns.id, schema.payrollItems.runId))
    .where(eq(schema.payrollItems.id, itemId))
    .limit(1);
  if (!row) throw notFound("Payslip");
  const own = row.userId === user.id;
  const staff = can(user.role, "payroll.view");
  if (!staff && !(own && (row.status === "approved" || row.status === "paid"))) throw new HttpError(404, "Payslip not found");
  const { pdf, filename } = await payslipPdf(itemId, { revealIds: own || can(user.role, "hr.pii") });
  await audit({ userId: user.id, action: "payroll.payslip.download", entityType: "payroll_item", entityId: itemId, summary: own ? "Own payslip" : filename, ...client });
  return fileResponse(pdf, filename, "application/pdf");
});
