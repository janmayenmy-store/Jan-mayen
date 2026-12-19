import { route } from "@/lib/api";
import { createClaim } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage" }, async ({ req, user }) => {
  const r = await createClaim(user.id, await req.json());
  return { id: r.id, message: `${r.claimNo} submitted for approval.` };
});
