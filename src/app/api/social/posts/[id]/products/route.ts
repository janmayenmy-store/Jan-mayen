import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { setPostProducts } from "@/lib/services/social-queries";

export const PUT = route({ permission: "social.manage", body: z.object({ productIds: z.array(zUuid).max(100) }) }, async ({ params, body, user }) =>
  setPostProducts(user.id, zUuid.parse(params.id), body.productIds),
);
