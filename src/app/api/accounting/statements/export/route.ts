import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { localDate, parsePeriod } from "@/lib/dates";
import { financialYear } from "@/lib/services/analytics/finance";
import { parseCompare, statementDoc, type StatementView } from "@/lib/services/statement-docs";

const date = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const query = z.object({
  view: z.enum(["pl", "bs", "cf", "tb"]).default("pl"),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  asOf: date.optional(),
  compare: z.string().optional(),
  format: zFormat.default("pdf"),
});

export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const view = query.view as StatementView;
  const today = localDate();
  let p;
  if (view === "bs") p = { start: query.asOf ?? today, end: query.asOf ?? today };
  else if (view === "tb" && !query.period) {
    const end = query.asOf ?? today;
    p = { start: (await financialYear(end)).start, end };
  } else p = parsePeriod(query, "mtd");
  const doc = await statementDoc(view, p, parseCompare(view, query.compare));
  return documentResponse(doc, query.format, `${doc.sheets[0].name.toLowerCase().replace(/\s+/g, "-")}-${p.end}`);
});
