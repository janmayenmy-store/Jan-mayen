import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { saveAssetTax } from "@/lib/services/tax-computation";

const body = z.object({ taxResidualBf: z.number().nullable(), taxSmallValue: z.boolean() });

/** An asset's residual expenditure brought forward and whether it is claimed as a small value asset. */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user, params }) => {
  const r = await saveAssetTax(user.id, zUuid.parse(params.id), body);
  return { id: r.id, message: `Saved the tax values for ${r.assetNo}.` };
});
