import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { sst02Doc, sst02Figures } from "@/lib/services/sst-return";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const amount = z.coerce.number().min(0).max(1e12).default(0);
const query = z.object({
  kind: z.enum(["sales_tax", "service_tax"]),
  start: date,
  end: date,
  format: zFormat.default("xlsx"),
  // Items the ERP does not track, as entered on the worksheet.
  cards: z.coerce.number().int().min(0).max(1e9).default(0),
  creditNoteTax: z.coerce.number().min(0).max(1e12).optional(),
  salesTaxDeduction: amount,
  serviceTaxDeduction: amount,
  badDebtRelief: amount,
  salesTaxAdjustment: amount,
  penaltyPct: z.coerce.number().min(0).max(100).default(0),
});

/** The SST-02 return for one taxable period, laid out by the form's items, with the preparer's entries. */
export const GET = route({ permission: "accounting.view", query }, async ({ query: q }) => {
  const ret = await sst02Figures(q.kind, { start: q.start, end: q.end });
  const doc = sst02Doc(ret, {
    cards: q.cards,
    creditNoteTax: q.creditNoteTax ?? null,
    salesTaxDeduction: q.salesTaxDeduction,
    serviceTaxDeduction: q.serviceTaxDeduction,
    badDebtRelief: q.badDebtRelief,
    salesTaxAdjustment: q.salesTaxAdjustment,
    penaltyPct: q.penaltyPct,
  });
  return documentResponse(doc, q.format, `sst-02-${q.kind.replace("_", "-")}-${q.start}-to-${q.end}`);
});
