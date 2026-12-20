import { route } from "@/lib/api";
import { saveRate } from "@/lib/services/fx";
import { RATE_SCHEMA } from "@/lib/services/fx-schemas";

/** Saves the rate for a currency and date (replacing one already held for that date). */
export const POST = route({ permission: "accounting.manage", body: RATE_SCHEMA }, async ({ body, user }) => {
  const r = await saveRate(user.id, body);
  return { id: r.row.id, message: `${r.row.currency} on ${r.row.rateDate}: RM ${Number(r.row.rate)}${r.replaced ? " (replaced the earlier rate for that date)" : ""}` };
});
