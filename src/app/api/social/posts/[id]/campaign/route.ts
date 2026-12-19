import { z } from "zod";
import { route, zUuid, notFound } from "@/lib/api";
import { campaignExists, setPostCampaign } from "@/lib/services/marketing";

/** Links a post to a campaign by hand (or unlinks it). Buffer syncs keep a manual choice. */
export const POST = route({ permission: "social.manage", body: z.object({ campaignId: zUuid.nullable() }) }, async ({ params, body, user }) => {
  if (body.campaignId && !(await campaignExists(body.campaignId))) throw notFound("Campaign");
  return setPostCampaign(user.id, zUuid.parse(params.id), body.campaignId);
});
