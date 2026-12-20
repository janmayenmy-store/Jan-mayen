import { z } from "zod";
import { route, zDate } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { closeFinancialYear } from "@/lib/services/year-end";

/** Closes a financial year: allocates its profit to the partners' current accounts and locks the period to its end. */
export const POST = route({ permission: "accounting.lock", body: z.object({ yearEnd: zDate }) }, async ({ body, user, client }) => {
  const r = await closeFinancialYear(user.id, body.yearEnd, client);
  const profit = Number(r.profit);
  return {
    id: r.id,
    message: `Closed the year ended ${formatDate(r.yearEnd)}. ${profit === 0 ? "There was no profit to allocate." : `${profit > 0 ? "Profit" : "Loss"} allocated in ${r.entryNo}.`} The period is locked to ${formatDate(r.yearEnd)}.`,
  };
});
