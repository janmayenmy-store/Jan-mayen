import { z } from "zod";
import { route, zDate } from "@/lib/api";
import { postOpeningInventory } from "@/lib/services/accounting";

/** Posts costed opening stock once: Dr 1200 Inventory / Cr 3900 Opening balance equity. */
export const POST = route({ permission: "accounting.manage", body: z.object({ date: zDate }) }, async ({ body, user }) => {
  const res = await postOpeningInventory(user.id, body.date);
  return { id: res?.id, message: `Posted ${res?.entryNo}.` };
});
