import { route } from "@/lib/api";
import { createPartner } from "@/lib/services/partners";

/** Adds a partner, with their capital and current accounts. The profit-sharing ratios drive the year-end close. */
export const POST = route({ permission: "accounting.lock" }, async ({ req, user }) => {
  const p = await createPartner(user.id, await req.json());
  return { id: p.id, message: `${p.name} added with accounts ${p.capitalCode} (capital) and ${p.currentCode} (current account)` };
});
