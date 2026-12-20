import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { localDate, parsePeriod } from "@/lib/dates";
import { financialYear } from "@/lib/services/analytics/finance";
import { changesInEquityDoc, retainedEarningsDoc } from "@/lib/services/equity-reports";

const query = z.object({
  report: z.enum(["changes", "retained"]).default("changes"),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  format: zFormat.default("xlsx"),
});

export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  if (query.report === "retained") return documentResponse(await retainedEarningsDoc(), query.format, `retained-earnings-${localDate()}`);
  const p = query.period ? parsePeriod(query, "ytd") : await financialYear(localDate());
  return documentResponse(await changesInEquityDoc(p), query.format, `changes-in-equity-${p.start}-to-${p.end}`);
});
