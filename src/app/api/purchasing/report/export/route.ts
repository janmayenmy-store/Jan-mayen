import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { parsePeriod } from "@/lib/dates";
import { purchaseReportDoc } from "@/lib/services/payables-reports";

const query = z.object({ period: z.string().optional(), from: z.string().optional(), to: z.string().optional(), format: zFormat.default("xlsx") });

/** Purchases in a period: invoices and credit notes by supplier, and goods received by product. */
export const GET = route({ permission: "purchasing.view", query }, async ({ query }) => {
  const p = parsePeriod(query, "mtd");
  return documentResponse(await purchaseReportDoc(p), query.format, `purchases-${p.start}-to-${p.end}`);
});
