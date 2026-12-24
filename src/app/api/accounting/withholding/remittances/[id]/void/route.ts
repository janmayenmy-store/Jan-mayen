import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { voidRemittance } from "@/lib/services/withholding-tax";

/** Voids a remittance recorded in error; the tax is owed again. */
export const POST = route({ permission: "accounting.manage", body: z.object({ reason: z.string().max(500) }) }, async ({ params, body, user }) => {
  const r = await voidRemittance(user.id, zUuid.parse(params.id), body.reason);
  return { ok: true, message: `${r.remittanceNo} is void; the tax is owed to LHDN again.` };
});
