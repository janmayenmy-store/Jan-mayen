import { route } from "@/lib/api";
import { createRequisition } from "@/lib/services/purchasing";
import { REQUISITION_SCHEMA } from "@/lib/services/purchasing-schemas";

export const POST = route({ permission: "purchasing.manage", body: REQUISITION_SCHEMA }, async ({ body, user }) => {
  const r = await createRequisition(user.id, body);
  return { id: r.id, message: `${r.requisitionNo} saved as a draft.` };
});
