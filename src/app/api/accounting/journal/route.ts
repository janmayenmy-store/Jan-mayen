import { z } from "zod";
import { route, zDate, zMoney } from "@/lib/api";
import { createManualJournal } from "@/lib/services/accounting";

const body = z.object({
  date: zDate,
  description: z.string().trim().min(3, "Describe the entry").max(300),
  lines: z
    .array(
      z.object({
        accountCode: z.string().trim().min(1, "Choose an account"),
        debit: zMoney.nullable().optional(),
        credit: zMoney.nullable().optional(),
        description: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .min(2, "A journal needs at least two lines"),
});

/** Manual journal on the management ledger. Balanced debits and credits; the period lock is enforced. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const res = await createManualJournal(user.id, {
    date: body.date,
    description: body.description,
    lines: body.lines.map((l) => ({ accountCode: l.accountCode, debit: l.debit ?? 0, credit: l.credit ?? 0, description: l.description ?? undefined })),
  });
  return { id: res?.id, entryNo: res?.entryNo, message: `Posted ${res?.entryNo}.` };
});
