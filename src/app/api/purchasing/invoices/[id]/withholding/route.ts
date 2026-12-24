import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { setInvoiceWithholdings, withholdingLineInput } from "@/lib/services/withholding-tax";

/** Sets the withholding tax on a draft supplier invoice (an empty list removes it). */
export const PUT = route({ permission: "accounting.manage", body: z.object({ lines: z.array(withholdingLineInput).max(10) }) }, async ({ params, body, user }) => {
  const r = await setInvoiceWithholdings(user.id, zUuid.parse(params.id), body.lines);
  return { ok: true, ...r, message: body.lines.length ? `RM ${r.withheld} to be withheld when the invoice is posted; the supplier is paid RM ${r.payable}.` : "Withholding tax removed." };
});
