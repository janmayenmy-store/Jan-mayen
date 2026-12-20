import { z } from "zod";
import { documentResponse, route, zDate, zFormat, zUuid } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { bankReconciliationDoc } from "@/lib/services/bank-reconciliation";

const query = z.object({
  asOf: zDate.optional(),
  /** The closing balance from the bank statement, when the imported lines carry none. */
  statementBalance: z.string().regex(/^-?\d+(\.\d{1,2})?$/, "Enter the balance as a number").optional(),
  format: zFormat.default("pdf"),
});

/** Bank reconciliation statement as at a date, as PDF, Excel or CSV. */
export const GET = route({ permission: "accounting.view", query }, async ({ query, params }) => {
  const asOf = query.asOf ?? localDate();
  const doc = await bankReconciliationDoc(zUuid.parse(params.id), asOf, query.statementBalance === undefined ? null : Number(query.statementBalance));
  return documentResponse(doc, query.format, `bank-reconciliation-${asOf}`);
});
