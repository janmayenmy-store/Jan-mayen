import { route, zUuid } from "@/lib/api";
import { deleteCampaign, updateCampaign } from "@/lib/services/marketing";

export const PATCH = route({ permission: "marketing.manage" }, async ({ params, req, user }) => updateCampaign(user.id, zUuid.parse(params.id), await req.json()));

export const DELETE = route({ permission: "marketing.manage" }, async ({ params, user }) => ({
  ...(await deleteCampaign(user.id, zUuid.parse(params.id))),
  redirect: "/marketing/campaigns",
}));
