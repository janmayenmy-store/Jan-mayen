import { z } from "zod";
import { documentResponse, route, zDate, zFormat } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { payablesAgeingDoc } from "@/lib/services/payables-reports";

const query = z.object({ asOf: zDate.optional(), format: zFormat.default("xlsx") });

/** Accounts payable ageing as at a date, agreed to the 2000 control account. */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const asOf = query.asOf ?? localDate();
  return documentResponse(await payablesAgeingDoc(asOf), query.format, `payables-ageing-${asOf}`);
});
