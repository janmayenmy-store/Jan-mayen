import { audit } from "@/lib/audit";
import { route } from "@/lib/api";
import { requireShopifyClient } from "@/lib/integrations/shopify/client";
import { listWebhooks, registerWebhooks, webhookEndpoint, WEBHOOK_TOPICS } from "@/lib/integrations/shopify/webhooks";

export const GET = route({ permission: "integrations.manage" }, async () => {
  const subs = await listWebhooks(await requireShopifyClient());
  const uri = webhookEndpoint();
  return { uri, topics: WEBHOOK_TOPICS.map((t) => ({ topic: t, registered: subs.some((s) => s.topic === t && s.uri === uri) })), other: subs.filter((s) => s.uri !== uri) };
});

export const POST = route({ permission: "integrations.manage" }, async ({ user, client }) => {
  const res = await registerWebhooks();
  await audit({ userId: user.id, action: "integration.shopify.webhooks_register", entityType: "integration", entityId: "shopify", after: res, ...client });
  const failed = res.results.filter((r) => r.status === "failed");
  return {
    ...res,
    message: failed.length ? `${failed.length} topic(s) failed: ${failed.map((f) => `${f.topic} (${f.error})`).join(", ")}` : "All webhook topics are registered.",
  };
});
