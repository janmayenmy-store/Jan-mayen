import { route, zUuid } from "@/lib/api";
import { deleteRate } from "@/lib/services/fx";

/** Deletes a rate entered in error. Documents and revaluations keep the rate they were posted at. */
export const DELETE = route({ permission: "accounting.manage" }, async ({ params, user }) => {
  const r = await deleteRate(user.id, zUuid.parse(params.id));
  return { ok: true, message: `${r.currency} rate for ${r.rateDate} deleted.` };
});
