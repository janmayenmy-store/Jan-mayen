import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { addHolidays, removeHoliday } from "@/lib/services/hr";

export const POST = route({ permission: "hr.manage", body: z.object({ text: z.string().max(20_000) }) }, async ({ body, user }) => {
  const r = await addHolidays(user.id, body.text);
  return { ok: true, message: `${r.added} holiday(s) saved.` };
});

export const DELETE = route({ permission: "hr.manage", query: z.object({ id: zUuid }) }, async ({ query, user }) => {
  await removeHoliday(user.id, query.id);
  return { ok: true, message: "Removed." };
});
