import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { localDate, parsePeriod } from "@/lib/dates";
import { filterRows, paymentsDue, paymentsDueDoc } from "@/lib/services/payments-due";

const query = z.object({
  format: zFormat.default("xlsx"),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  status: z.enum(["unpaid", "paid", "all"]).default("unpaid"),
  type: z.string().optional(),
  timing: z.string().optional(),
});

/** The payments-due list as a checklist (CSV, Excel or PDF), with the ledger check on its own sheet. */
export const GET = route({ permission: "accounting.view", query }, async ({ query, user }) => {
  const period = parsePeriod(query, "30d");
  const d = await paymentsDue({ paidFrom: period.start, paidTo: period.end, payroll: can(user.role, "payroll.view") });
  const rows = filterRows(d.rows, { status: query.status, type: query.type, timing: query.status === "paid" ? undefined : query.timing });
  return documentResponse(paymentsDueDoc(d, rows), query.format, `payments-due-${localDate()}`);
});
