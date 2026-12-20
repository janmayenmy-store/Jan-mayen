import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { localDate, parsePeriod } from "@/lib/dates";
import { financialYear } from "@/lib/services/analytics/finance";
import { generalLedgerDoc } from "@/lib/services/general-ledger";

const query = z.object({
  account: z.string().regex(/^[0-9A-Za-z-]{1,20}$/).optional(),
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  format: zFormat.default("xlsx"),
});

export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const today = localDate();
  const p = query.period ? parsePeriod(query, "mtd") : { start: (await financialYear(today)).start, end: today };
  const doc = await generalLedgerDoc({ from: p.start, to: p.end, account: query.account });
  return documentResponse(doc, query.format, `general-ledger${query.account ? `-${query.account}` : ""}-${p.start}-to-${p.end}`);
});
