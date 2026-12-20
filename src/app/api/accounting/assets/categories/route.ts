import { route } from "@/lib/api";
import { createAssetCategory } from "@/lib/services/fixed-assets";
import { CATEGORY_SCHEMA } from "@/lib/services/fixed-assets-schemas";

export const POST = route({ permission: "accounting.manage", body: CATEGORY_SCHEMA }, async ({ body, user }) => {
  const c = await createAssetCategory(user.id, body);
  return { id: c.id, message: `Category ${c.name} added` };
});
