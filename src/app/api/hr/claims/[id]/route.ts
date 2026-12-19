import { z } from "zod";
import { HttpError, route, zDate, zUuid } from "@/lib/api";
import { can, type Permission } from "@/lib/auth/rbac";
import { cancelClaim, decideClaim, payClaimDirect, reverseClaimPayment } from "@/lib/services/hr";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(300).nullish() }),
  z.object({ action: z.literal("reject"), note: z.string().trim().max(300).nullish() }),
  z.object({ action: z.literal("cancel") }),
  z.object({ action: z.literal("pay"), date: zDate, bankAccountId: zUuid }),
  z.object({ action: z.literal("reverse"), reason: z.string().trim().min(3).max(300) }),
]);

const NEEDS: Record<z.infer<typeof body>["action"], Permission> = { approve: "hr.approve", reject: "hr.approve", cancel: "hr.manage", pay: "payroll.approve", reverse: "payroll.approve" };

export const POST = route({ permission: "hr.view", body }, async ({ params, body, user }) => {
  if (!can(user.role, NEEDS[body.action])) throw new HttpError(403, "You do not have permission for this action");
  const id = zUuid.parse(params.id);
  switch (body.action) {
    case "approve":
    case "reject":
      await decideClaim(user.id, id, body.action === "approve" ? "approved" : "rejected", body.note);
      return { ok: true, message: body.action === "approve" ? "Approved." : "Rejected." };
    case "cancel":
      await cancelClaim(user.id, id);
      return { ok: true, message: "Cancelled." };
    case "pay":
      await payClaimDirect(user.id, id, body);
      return { ok: true, message: "Payment recorded." };
    case "reverse":
      await reverseClaimPayment(user.id, id, body.reason);
      return { ok: true, message: "Payment reversed." };
  }
});
