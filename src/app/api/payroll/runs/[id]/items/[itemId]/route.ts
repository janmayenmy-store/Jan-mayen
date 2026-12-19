import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { addManualLine, removeManualLine, updateItem } from "@/lib/services/payroll/payroll";

export const PATCH = route({ permission: "payroll.manage" }, async ({ params, req, user }) => {
  await updateItem(user.id, zUuid.parse(params.id), zUuid.parse(params.itemId), await req.json());
  return { ok: true, message: "Saved." };
});

export const POST = route({ permission: "payroll.manage" }, async ({ params, req, user }) => {
  await addManualLine(user.id, zUuid.parse(params.id), zUuid.parse(params.itemId), await req.json());
  return { ok: true, message: "Line added and figures recalculated." };
});

export const DELETE = route({ permission: "payroll.manage", query: z.object({ lineId: zUuid }) }, async ({ params, query, user }) => {
  await removeManualLine(user.id, zUuid.parse(params.id), zUuid.parse(params.itemId), query.lineId);
  return { ok: true, message: "Line removed." };
});
