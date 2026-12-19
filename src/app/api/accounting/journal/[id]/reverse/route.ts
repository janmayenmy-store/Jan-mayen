import { z } from "zod";
import { route, zDate, zUuid } from "@/lib/api";
import { localDate } from "@/lib/dates";
import { reverseJournal } from "@/lib/services/accounting";

const body = z.object({ reason: z.string().trim().min(3, "Give a reason").max(300), date: zDate.optional() });

/** Reverses a manual journal with an equal and opposite entry. Automatic postings are corrected at their source. */
export const POST = route({ permission: "accounting.manage", body }, async ({ params, body, user }) => {
  const res = await reverseJournal(zUuid.parse(params.id), user.id, body.reason, body.date ?? localDate());
  return { id: res?.id, message: `Reversed${res?.entryNo ? ` by ${res.entryNo}` : ""}.`, redirect: res?.id ? `/accounting/journal/${res.id}` : undefined };
});
