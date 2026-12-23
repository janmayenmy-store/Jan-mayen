import { z } from "zod";
import { route, zDate } from "@/lib/api";
import { formatDate } from "@/lib/dates";
import { formatMYR } from "@/lib/money";
import { finaliseTaxComputation } from "@/lib/services/tax-computation";

/** Finalises the tax computation for a closed financial year. Finance Manager and above. */
export const POST = route({ permission: "accounting.lock", body: z.object({ yearEnd: zDate }) }, async ({ body, user }) => {
  const r = await finaliseTaxComputation(user.id, body.yearEnd);
  return { id: r.id, message: `Finalised the tax computation for the year ended ${formatDate(r.yearEnd)}: tax ${formatMYR(r.tax)}.` };
});
