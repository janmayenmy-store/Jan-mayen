import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { refreshSubmission, submitEinvoices } from "@/lib/services/einvoice-submission";

const body = z.object({ ids: z.array(zUuid).min(1, "Choose the documents to submit").max(500) });

/**
 * Submits ready e-Invoices to MyInvois (the environment set in Settings → Company). LHDN validates them within
 * seconds to minutes; one status check is made here, and the worker follows up every two minutes.
 */
export const POST = route({ permission: "accounting.manage", body }, async ({ body, user }) => {
  const result = await submitEinvoices(user.id, body.ids);
  await new Promise((r) => setTimeout(r, 4000));
  for (const s of result.submissions) if (s.accepted) await refreshSubmission(s.submissionId).catch(() => null);
  const accepted = result.submissions.reduce((a, s) => a + s.accepted, 0);
  const refused = result.submissions.reduce((a, s) => a + s.rejected, 0);
  return {
    ok: true,
    ...result,
    message: `Sent to MyInvois ${result.environment}: ${accepted} accepted${refused ? `, ${refused} refused (see each document)` : ""}. LHDN's validation result appears on each document.`,
  };
});
