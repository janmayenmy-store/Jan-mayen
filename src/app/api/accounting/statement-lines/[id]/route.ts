import { z } from "zod";
import { route, zMoney, zUuid } from "@/lib/api";
import { bookStatementLine, matchStatementLine, setStatementLineStatus } from "@/lib/services/accounting";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("match"), journalLineId: zUuid }),
  z.object({ action: z.literal("exclude") }),
  z.object({ action: z.literal("unmatch") }),
  z.object({
    action: z.literal("book"),
    description: z.string().trim().max(200).default(""),
    lines: z.array(z.object({ accountCode: z.string().trim().min(1, "Choose an account"), amount: zMoney })).min(1, "Allocate the amount to at least one account"),
  }),
]);

/** Reconciliation actions on one bank statement line. */
export const POST = route({ permission: "accounting.manage", body }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  switch (body.action) {
    case "match":
      await matchStatementLine(user.id, id, body.journalLineId);
      return { ok: true, message: "Matched." };
    case "exclude":
      await setStatementLineStatus(user.id, id, "excluded");
      return { ok: true, message: "Excluded from reconciliation." };
    case "unmatch":
      await setStatementLineStatus(user.id, id, "unmatched");
      return { ok: true, message: "Moved back to unreconciled." };
    case "book": {
      const entry = await bookStatementLine(user.id, id, { description: body.description, lines: body.lines });
      return { ok: true, id: entry.id, message: `Posted ${entry.entryNo} and reconciled.` };
    }
  }
});
