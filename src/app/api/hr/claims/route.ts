import { route } from "@/lib/api";
import { createClaim } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage" }, async ({ req, user }) => {
  const { draftId, ...claim } = (await req.json()) as Record<string, unknown>;
  const r = await createClaim(user.id, claim, { draftId: typeof draftId === "string" ? draftId : null });
  return { id: r.id, message: `${r.claimNo} submitted for approval.` };
});
