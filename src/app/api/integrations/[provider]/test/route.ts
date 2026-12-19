import { badRequest, route } from "@/lib/api";
import { getCredentials, type Provider } from "@/lib/integrations/credentials";
import { testIntegration } from "@/lib/integrations/test-connection";

export const POST = route({ permission: "integrations.manage" }, async ({ params }) => {
  const provider = params.provider as Provider;
  if (!["shopify", "buffer", "anthropic", "smtp"].includes(provider)) throw badRequest("Unknown integration");
  const creds = await getCredentials(provider);
  if (!creds) throw badRequest("Not configured yet");
  const res = await testIntegration(provider, creds as never);
  if (!res.ok) throw badRequest(res.message);
  return { ok: true, message: res.message, metadata: res.metadata };
});
