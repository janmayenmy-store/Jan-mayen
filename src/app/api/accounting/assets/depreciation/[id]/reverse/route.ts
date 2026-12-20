import { route } from "@/lib/api";
import { reverseDepreciationRun } from "@/lib/services/fixed-assets";
import { REASON_SCHEMA } from "@/lib/services/fixed-assets-schemas";

export const POST = route({ permission: "accounting.manage", body: REASON_SCHEMA }, async ({ body, user, params }) => {
  await reverseDepreciationRun(user.id, params.id, body.reason);
  return { message: "Run reversed; the month can be run again" };
});
