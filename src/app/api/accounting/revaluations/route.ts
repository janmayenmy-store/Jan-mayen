import { route } from "@/lib/api";
import { postRevaluation } from "@/lib/services/fx";
import { REVALUATION_SCHEMA } from "@/lib/services/fx-schemas";

/** Revalues open foreign-currency payables at the end of a month and reverses the adjustment the next day. */
export const POST = route({ permission: "accounting.manage", body: REVALUATION_SCHEMA }, async ({ body, user }) => {
  const r = await postRevaluation(user.id, body.month);
  const g = Number(r.gain);
  return { id: r.id, message: `${r.runNo}: ${r.documents} document${r.documents === 1 ? "" : "s"} revalued at ${r.periodEnd}, unrealised ${g >= 0 ? "gain" : "loss"} RM ${Math.abs(g).toFixed(2)}, reversed the next day.` };
});
