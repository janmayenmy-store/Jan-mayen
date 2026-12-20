import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { parsePeriod } from "@/lib/dates";
import { sstDoc } from "@/lib/services/sst-docs";

const query = z.object({ period: z.string().optional(), from: z.string().optional(), to: z.string().optional(), format: zFormat.default("xlsx") });

/** Tax charged on Shopify orders in a period, by tax line, less refunds. */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const p = parsePeriod(query, "last_month");
  return documentResponse(await sstDoc(p), query.format, `sst-${p.start}-to-${p.end}`);
});
