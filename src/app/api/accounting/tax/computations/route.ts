import { z } from "zod";
import { route, zDate } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { saveTaxInputs } from "@/lib/services/tax-computation";

const amount = z.number().nonnegative().nullable().optional();
const body = z.object({
  yearEnd: zDate,
  inputs: z.object({
    adjustments: z
      .array(z.object({ id: z.string().max(40).default(""), description: z.string().max(200), kind: z.enum(["add", "deduct"]), stage: z.enum(["business", "total"]), amount: z.number() }))
      .max(100),
    lossesBf: amount,
    unabsorbedCaBf: amount,
    note: z.string().max(2000).nullable().optional(),
  }),
});

/** Saves the draft tax computation's inputs for a financial year. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const r = await saveTaxInputs(user.id, body.yearEnd, body.inputs);
  return { id: r.id, message: `Saved the draft for the year ended ${formatDate(r.yearEnd)}.` };
});
