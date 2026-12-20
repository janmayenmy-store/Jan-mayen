import { route, zUuid } from "@/lib/api";
import { cancelRevaluation } from "@/lib/services/fx";
import { REVALUATION_CANCEL_SCHEMA } from "@/lib/services/fx-schemas";

/** Cancels a revaluation run: its entry and its next-day reversal are both reversed. */
export const POST = route({ permission: "accounting.manage", body: REVALUATION_CANCEL_SCHEMA }, async ({ params, body, user }) => {
  const r = await cancelRevaluation(user.id, zUuid.parse(params.id), body.reason);
  return { ok: true, message: `${r.runNo} cancelled.` };
});
