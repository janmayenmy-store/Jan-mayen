import { route, zUuid } from "@/lib/api";
import { updatePartner } from "@/lib/services/partners";

export const PATCH = route({ permission: "accounting.lock" }, async ({ req, user, params }) => {
  const p = await updatePartner(user.id, zUuid.parse(params.id), await req.json());
  return { id: p.id, message: `${p.name} saved` };
});
