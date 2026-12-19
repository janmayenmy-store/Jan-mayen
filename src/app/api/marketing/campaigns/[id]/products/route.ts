import { z } from "zod";
import { route, zUuid, notFound } from "@/lib/api";
import { campaignExists, setCampaignProducts } from "@/lib/services/marketing";

/** Replaces the campaign's featured products (used for the product sales comparison on the campaign page). */
export const PUT = route({ permission: "marketing.manage", body: z.object({ productIds: z.array(zUuid).max(500) }) }, async ({ params, body, user }) => {
  const id = zUuid.parse(params.id);
  if (!(await campaignExists(id))) throw notFound("Campaign");
  return setCampaignProducts(user.id, id, body.productIds);
});
