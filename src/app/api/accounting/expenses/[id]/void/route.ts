import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { submitForPosting, submitResponse } from "@/lib/services/approvals";

/** Voids an expense: its ledger entry is reversed (dated today, or the first open day if the period is locked). */
export const POST = route({ permission: "accounting.manage", body: z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) }) }, async ({ params, body, user }) => {
  return submitResponse(await submitForPosting("expense_void", { id: zUuid.parse(params.id), reason: body.reason }, user));
});
