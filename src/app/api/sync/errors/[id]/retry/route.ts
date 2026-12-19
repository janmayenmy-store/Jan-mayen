import { route, badRequest } from "@/lib/api";
import { audit } from "@/lib/audit";
import { retrySyncError } from "@/lib/integrations/shopify/sync";
import { ShopifyError } from "@/lib/integrations/shopify/client";

export const POST = route({ permission: "sync.run" }, async ({ params, user, client }) => {
  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) throw badRequest("Invalid error id");
  try {
    await retrySyncError(id);
  } catch (err) {
    if (err instanceof ShopifyError) throw err;
    throw badRequest(err instanceof Error ? err.message : String(err));
  }
  await audit({ userId: user.id, action: "sync.error.retry", entityType: "sync_error", entityId: String(id), ...client });
  return { ok: true, message: "Record re-synced." };
});
