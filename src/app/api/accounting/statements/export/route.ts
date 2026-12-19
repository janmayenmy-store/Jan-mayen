import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { localDate, parsePeriod } from "@/lib/dates";
import { statementDoc, type StatementView } from "@/lib/services/statement-docs";

const query = z.object({
  view: z.enum(["pl", "bs", "cf", "tb"]).default("pl"),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  asOf: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  format: zFormat.default("pdf"),
});

export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const view = query.view as StatementView;
  const p = view === "bs" || view === "tb" ? { start: query.asOf ?? localDate(), end: query.asOf ?? localDate() } : parsePeriod(query, "mtd");
  const doc = await statementDoc(view, p);
  return documentResponse(doc, query.format, `${doc.sheets[0].name.toLowerCase().replace(/\s+/g, "-")}-${p.end}`);
});
