import { route, zUuid } from "@/lib/api";
import { prepareAgain } from "@/lib/services/einvoices";

/** Rebuilds a draft from the current records (after the company, customer or supplier details are fixed). */
export const POST = route({ permission: "accounting.manage" }, async ({ params, user }) => {
  const doc = await prepareAgain(user.id, zUuid.parse(params.id));
  return { id: doc.id, message: `Prepared ${doc.codeNumber} again: ${doc.status === "ready" ? "ready to submit" : "errors remain"}.` };
});
