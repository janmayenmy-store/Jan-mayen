import { z } from "zod";
import { HttpError, route, zDate, zUuid } from "@/lib/api";
import { can, type Permission } from "@/lib/auth/rbac";
import { cancelClaim, decideClaim, payClaimDirect, reverseClaimPayment } from "@/lib/services/hr";

const body = z.discriminatedUnion("action", [
  z.object({ action: z.literal("approve"), note: z.string().trim().max(300).nullish() }),
  z.object({ action: z.literal("reject"), note: z.string().trim().max(300).nullish() }),
  z.object({ action: z.literal("cancel"), reason: z.string().trim().max(300).nullish() }),
  z.object({ action: z.literal("pay"), date: zDate, bankAccountId: zUuid }),
  z.object({ action: z.literal("reverse"), reason: z.string().trim().min(3, "Give a reason").max(300), cancel: z.boolean().optional() }),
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
    case "cancel": {
      const r = await cancelClaim(user.id, id, { reason: body.reason });
      return { ok: true, message: r.fromRun ? `Cancelled and removed from ${r.fromRun}; that employee's pay was recalculated.` : "Cancelled." };
    }
    case "pay":
      await payClaimDirect(user.id, id, body);
      return { ok: true, message: "Payment recorded." };
    case "reverse":
      await reverseClaimPayment(user.id, id, body.reason, { cancel: body.cancel });
      return { ok: true, message: body.cancel ? "Payment reversed and claim cancelled." : "Payment reversed; the claim is approved and can be paid again." };
  }
});
