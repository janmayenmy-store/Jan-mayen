import { route } from "@/lib/api";
import { createCampaign } from "@/lib/services/marketing";

export const POST = route({ permission: "marketing.manage" }, async ({ req, user }) => createCampaign(user.id, await req.json()));
