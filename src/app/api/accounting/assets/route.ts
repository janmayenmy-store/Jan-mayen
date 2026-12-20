import { route } from "@/lib/api";
import { createAsset } from "@/lib/services/fixed-assets";
import { ASSET_SCHEMA } from "@/lib/services/fixed-assets-schemas";

/** Registers a fixed asset; posts its purchase or opening entry when the funding calls for one. */
export const POST = route({ permission: "accounting.manage", body: ASSET_SCHEMA }, async ({ body, user }) => {
  const a = await createAsset(user.id, body);
  return { id: a.id, message: `${a.assetNo} registered` };
});
