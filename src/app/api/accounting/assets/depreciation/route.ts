import { route } from "@/lib/api";
import { monthLabel, runDepreciation } from "@/lib/services/fixed-assets";
import { RUN_SCHEMA } from "@/lib/services/fixed-assets-schemas";

export const POST = route({ permission: "accounting.manage", body: RUN_SCHEMA }, async ({ body, user }) => {
  const r = await runDepreciation(user.id, body.period);
  const catchUp = r.catchUps ? `, including missed months for ${r.catchUps} asset${r.catchUps === 1 ? "" : "s"}` : "";
  return { message: `${monthLabel(r.period)}: RM ${r.total} on ${r.assets} asset${r.assets === 1 ? "" : "s"}${catchUp}` };
});
