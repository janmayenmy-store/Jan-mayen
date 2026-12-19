import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { voidExpense } from "@/lib/services/accounting";

/** Voids an expense: its ledger entry is reversed (dated today, or the first open day if the period is locked). */
export const POST = route({ permission: "accounting.manage", body: z.object({ reason: z.string().trim().min(3, "Give a reason").max(300) }) }, async ({ params, body, user }) => {
  await voidExpense(zUuid.parse(params.id), user.id, body.reason);
  return { ok: true, message: "Expense voided and its posting reversed." };
});
