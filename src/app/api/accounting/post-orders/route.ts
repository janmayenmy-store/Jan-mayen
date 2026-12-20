import { z } from "zod";
import { route, zDate } from "@/lib/api";
import { postUnpostedOrders } from "@/lib/services/accounting";

const body = z.object({ start: zDate, end: zDate }).refine((b) => b.start <= b.end, { message: "The start date must be before the end date", path: ["end"] });

/** Posts counted orders in the period that have no ledger entry yet, and any Shopify stock changes not yet posted. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const res = await postUnpostedOrders(user.id, body);
  const failed = res.failed.length ? ` ${res.failed.length} failed; first: ${res.failed[0].order}: ${res.failed[0].error}` : "";
  const stock = res.stockDaysPosted ? ` Posted Shopify stock changes for ${res.stockDaysPosted} day${res.stockDaysPosted === 1 ? "" : "s"}.` : "";
  return { ...res, message: `Posted ${res.posted} order${res.posted === 1 ? "" : "s"}.${failed}${stock}` };
});
