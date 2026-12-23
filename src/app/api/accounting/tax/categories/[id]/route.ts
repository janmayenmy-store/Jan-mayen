import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { saveCategoryAllowances } from "@/lib/services/tax-computation";

const body = z.object({ caInitialPct: z.number().nullable(), caAnnualPct: z.number().nullable(), caQeCap: z.number().nullable() });

/** Capital allowance rates (initial, annual) and qualifying expenditure cap for an asset category. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user, params }) => {
  const r = await saveCategoryAllowances(user.id, zUuid.parse(params.id), body);
  return { id: r.id, message: `Saved the capital allowance rates for ${r.name}.` };
});
