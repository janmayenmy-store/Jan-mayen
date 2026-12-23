import { z } from "zod";
import { route } from "@/lib/api";
import { saveAccountTreatments } from "@/lib/services/tax-computation";

const body = z.object({
  items: z
    .array(
      z.object({
        accountCode: z.string().min(1).max(20),
        treatment: z.enum(["deductible", "not_deductible", "partly_deductible", "taxable", "not_taxable"]).nullable(),
        deductiblePct: z.number().nullable().optional(),
        note: z.string().max(300).nullable().optional(),
      }),
    )
    .min(1)
    .max(500),
});

/** Sets the tax treatment of income and expense accounts. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const r = await saveAccountTreatments(user.id, body.items);
  return { message: r.changed ? `Saved ${r.changed} change${r.changed === 1 ? "" : "s"}.` : "Nothing had changed." };
});
