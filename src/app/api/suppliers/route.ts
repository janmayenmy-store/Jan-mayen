import { route } from "@/lib/api";
import { createSupplier } from "@/lib/services/suppliers";

export const POST = route({ permission: "suppliers.manage" }, async ({ req, user }) => {
  const s = await createSupplier(user.id, await req.json());
  return { id: s.id, message: `Supplier ${s.code} added.` };
});
