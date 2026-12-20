import { route } from "@/lib/api";
import { cancelAsset } from "@/lib/services/fixed-assets";
import { REASON_SCHEMA } from "@/lib/services/fixed-assets-schemas";

export const POST = route({ permission: "accounting.manage", body: REASON_SCHEMA }, async ({ body, user, params }) => {
  await cancelAsset(user.id, params.id, body.reason);
  return { message: "Registration cancelled; any purchase entry has been reversed" };
});
