import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { cancelEinvoice } from "@/lib/services/einvoice-submission";

/** Cancels a valid e-Invoice in MyInvois within 72 hours of validation. A finance control: Finance Manager and above. */
export const POST = route({ permission: "accounting.lock", body: z.object({ reason: z.string().max(300) }) }, async ({ params, body, user }) => {
  await cancelEinvoice(user.id, zUuid.parse(params.id), body.reason);
  return { ok: true, message: "Cancelled in MyInvois." };
});
