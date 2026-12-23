import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { reopenTaxComputation } from "@/lib/services/tax-computation";

/** Reopens the latest final tax computation; it is kept on record and a new draft starts. Director or Super Administrator. */
export const POST = route({ permission: "accounting.reopen_year", body: z.object({ reason: z.string().trim().max(500).default("") }) }, async ({ body, user, params }) => {
  const r = await reopenTaxComputation(user.id, zUuid.parse(params.id), body.reason);
  return { id: r.draft.id, message: `Reopened the tax computation for the year ended ${formatDate(r.reopened.yearEnd)}. A new draft has started from the same inputs.` };
});
