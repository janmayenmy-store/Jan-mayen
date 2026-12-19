import { z } from "zod";
import { route, zUuid } from "@/lib/api";
import { setSupplierActive, updateSupplier } from "@/lib/services/suppliers";

export const PATCH = route({ permission: "suppliers.manage" }, async ({ params, req, user }) => {
  await updateSupplier(user.id, zUuid.parse(params.id), await req.json());
  return { ok: true, message: "Saved." };
});

export const POST = route({ permission: "suppliers.manage", body: z.object({ action: z.enum(["activate", "deactivate"]) }) }, async ({ params, body, user }) => {
  await setSupplierActive(user.id, zUuid.parse(params.id), body.action === "activate");
  return { ok: true, message: body.action === "activate" ? "Supplier reactivated." : "Supplier deactivated." };
});
