import { z } from "zod";
import { documentResponse, route, zDate, zFormat, zUuid } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { stockValuationDoc } from "@/lib/services/stock-valuation";

const query = z.object({ asOf: zDate.optional(), warehouseId: zUuid.optional(), format: zFormat.default("xlsx") });

/** Stock held and its value at the end of a date. */
export const GET = route({ permission: "inventory.valuation", query }, async ({ query }) => {
  const asOf = query.asOf ?? localDate();
  return documentResponse(await stockValuationDoc(asOf, { warehouseId: query.warehouseId }), query.format, `stock-valuation-${asOf}`);
});
