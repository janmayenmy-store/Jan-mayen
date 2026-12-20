import { z } from "zod";
import { route, zDate, zUuid } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";

const body = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300), date: zDate.optional() });

/** Reverses a manual journal with an equal and opposite entry. Automatic postings are corrected at their source. */
export const POST = route({ permission: "accounting.manage", body }, async ({ params, body, user }) => {
  return submitResponse(await submitForPosting("journal_reversal", { entryId: zUuid.parse(params.id), reason: body.reason, date: body.date ?? localDate() }, user));
});
