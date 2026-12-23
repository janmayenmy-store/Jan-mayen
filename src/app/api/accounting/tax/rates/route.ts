import { z } from "zod";
import { route } from "@/lib/api";
import { saveRateSet } from "@/lib/services/tax-computation";

const body = z.object({
  yearOfAssessment: z.coerce.number().int(),
  bands: z.array(z.object({ upTo: z.number().positive().nullable(), ratePct: z.number().min(0).max(100) })).min(1).max(10),
  smallValueMax: z.number().nullable(),
  smallValueCap: z.number().nullable(),
  source: z.string().max(4000),
});

/** Confirms the income tax rates for a year of assessment, with their source. Finance Manager and above. */
export const POST = route({ permission: "accounting.lock", body }, async ({ body, user }) => {
  const r = await saveRateSet(user.id, body);
  return { id: r.id, message: `Saved the rates for YA ${r.yearOfAssessment}.` };
});
