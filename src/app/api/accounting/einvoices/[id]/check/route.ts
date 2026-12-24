import { route, zUuid } from "@/lib/api";
import { refreshDocument } from "@/lib/services/einvoice-submission";

/** Asks LHDN for the document's current status now, instead of waiting for the worker. */
export const POST = route({ permission: "accounting.manage" }, async ({ params, user }) => {
  const r = await refreshDocument(user.id, zUuid.parse(params.id));
  return { ok: true, message: `LHDN status: ${r.status}${r.changed ? " (updated)" : ""}.` };
});
