import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { addRecurringItem, removeRecurringItem } from "@/lib/services/hr";

export const POST = route({ permission: "payroll.manage" }, async ({ params, req, user }) => {
  await addRecurringItem(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: "Recurring item added." };
});

export const DELETE = route({ permission: "payroll.manage", query: z.object({ itemId: zUuid }) }, async ({ params, query, user }) => {
  await removeRecurringItem(user.id, zUuid.parse(params.id), query.itemId);
  return { ok: true, message: "Removed." };
});
