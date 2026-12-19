import { z } from "zod";
import { documentResponse, HttpError, route } from "@/lib/api";
import { employeeForUser } from "@/lib/services/hr";
import { eaStatement } from "@/lib/services/payroll/documents";

export const GET = route({ permission: "self.service", query: z.object({ year: z.coerce.number().int().min(2020).max(2100) }) }, async ({ query, user }) => {
  const emp = await employeeForUser(user.id);
  if (!emp) throw new HttpError(403, "Your login is not linked to an employee record");
  const doc = await eaStatement(query.year, emp.id, true);
  return documentResponse(doc, "pdf", doc.title);
});
