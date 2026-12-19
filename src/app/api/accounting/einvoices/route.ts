import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { prepareConsolidatedEinvoice, prepareOrderEinvoice } from "@/lib/services/accounting";

const body = z.discriminatedUnion("type", [
  z.object({ type: z.literal("consolidated"), month: z.string().regex(/^\d{4}-\d{2}$/, "Choose a month") }),
  z.object({ type: z.literal("order"), orderId: zUuid }),
]);

/**
 * Prepares an LHDN e-Invoice document as a draft (or "ready" when company details are complete).
 * Nothing is submitted to MyInvois from here; that needs the company's own MyInvois onboarding.
 */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  if (body.type === "consolidated") {
    const [y, m] = body.month.split("-").map(Number);
    const doc = await prepareConsolidatedEinvoice(user.id, y, m);
    return { id: doc.id, message: `Prepared the consolidated e-Invoice for ${body.month} (${doc.status}).` };
  }
  const doc = await prepareOrderEinvoice(user.id, body.orderId);
  return { id: doc.id, message: `Prepared the e-Invoice (${doc.status}).` };
});
