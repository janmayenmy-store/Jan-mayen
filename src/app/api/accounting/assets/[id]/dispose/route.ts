import { route } from "@/lib/api";
import { disposeAsset } from "@/lib/services/fixed-assets";
import { DISPOSE_SCHEMA } from "@/lib/services/fixed-assets-schemas";

export const POST = route({ permission: "accounting.manage", body: DISPOSE_SCHEMA }, async ({ body, user, params }) => {
  const r = await disposeAsset(user.id, params.id, body);
  const result = Number(r.gain) >= 0 ? `gain RM ${r.gain}` : `loss RM ${Math.abs(Number(r.gain)).toFixed(2)}`;
  return { message: `${r.assetNo} disposed of: net book value RM ${r.nbv}, ${result}` };
});
