import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { reopenFinancialYear } from "@/lib/services/year-end";

/** Reopens the latest closed year: reverses its profit allocation and moves the lock back. Director or Super Administrator. */
export const POST = route({ permission: "accounting.reopen_year", body: z.object({ reason: z.string().trim().max(500).default("") }) }, async ({ body, user, params, client }) => {
  const r = await reopenFinancialYear(user.id, zUuid.parse(params.id), body.reason, client);
  return {
    id: r.id,
    message: `Reopened the year ended ${formatDate(r.yearEnd)}.${r.reversalEntryNo ? ` The allocation is reversed in ${r.reversalEntryNo}.` : ""} The period is now ${r.lockDate ? `locked to ${formatDate(r.lockDate)}` : "unlocked"}.`,
  };
});
