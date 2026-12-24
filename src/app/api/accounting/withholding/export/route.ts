import { z } from "zod";
import { documentResponse, route, zFormat } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { withholdingScheduleDoc } from "@/lib/services/withholding-tax";

const query = z.object({ remittanceId: z.string().uuid().optional(), format: zFormat.default("xlsx") });

/** The details each CP37 form asks for: unremitted items, or one remittance's. */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const doc = await withholdingScheduleDoc({ remittanceId: query.remittanceId });
  return documentResponse(doc, query.format, query.remittanceId ? `withholding-tax-${doc.subtitle?.split(" ")[0] ?? "remittance"}` : `withholding-tax-owed-${localDate()}`);
});
