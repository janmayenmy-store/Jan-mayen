import { route } from "@/lib/api";
import { updateAssetCategory } from "@/lib/services/fixed-assets";
import { CATEGORY_UPDATE_SCHEMA } from "@/lib/services/fixed-assets-schemas";

export const PATCH = route({ permission: "accounting.manage", body: CATEGORY_UPDATE_SCHEMA }, async ({ body, user, params }) => {
  await updateAssetCategory(user.id, params.id, body);
  return { message: "Category updated" };
});
