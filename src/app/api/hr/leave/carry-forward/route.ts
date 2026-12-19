import { z } from "zod";
import { route } from "@/lib/api";
import { carryForwardLeave } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage", body: z.object({ fromYear: z.number().int().min(2000).max(2100) }) }, async ({ body, user }) => {
  const r = await carryForwardLeave(user.id, body.fromYear);
  return { ok: true, message: `${r.created} carry-forward adjustment(s) created for ${body.fromYear + 1}.` };
});
