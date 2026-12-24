import { z } from "zod";
import { audit } from "@/lib/audit";
import { badRequest, route } from "@/lib/api";
import { maskSecret } from "@/lib/crypto";
import { credentialMetadata, deleteCredentials, getCredentials, saveCredentials, type Provider } from "@/lib/integrations/credentials";
import { testIntegration } from "@/lib/integrations/test-connection";

const schemas = {
  shopify: z.object({
    shopDomain: z.string().min(3),
    clientId: z.string().trim().nullish(),
    clientSecret: z.string().trim().nullish(),
    adminAccessToken: z.string().trim().nullish(),
    webhookSecret: z.string().trim().nullish(),
  }),
  buffer: z.object({ apiKey: z.string().trim().nullish(), organizationId: z.string().trim().nullish() }),
  anthropic: z.object({ apiKey: z.string().trim().nullish() }),
  myinvois_sandbox: z.object({ clientId: z.string().trim().nullish(), clientSecret: z.string().trim().nullish() }),
  myinvois_production: z.object({ clientId: z.string().trim().nullish(), clientSecret: z.string().trim().nullish() }),
  smtp: z.object({
    host: z.string().trim().min(1),
    port: z.coerce.number().int().min(1).max(65535),
    secure: z.boolean().default(false),
    user: z.string().trim().nullish(),
    password: z.string().nullish(),
    from: z.string().trim().min(3),
  }),
} as const;

const isProvider = (p: string): p is Provider => p in schemas;

/** Non-secret status only. Secrets are write-only: they are never sent back to the browser. */
export const GET = route({ permission: "integrations.manage" }, async ({ params }) => {
  if (!isProvider(params.provider)) throw badRequest("Unknown integration");
  const meta = (await credentialMetadata())[params.provider];
  return { configured: !!meta, ...meta };
});

export const PUT = route({ permission: "integrations.manage" }, async ({ params, req, user, client }) => {
  const provider = params.provider;
  if (!isProvider(provider)) throw badRequest("Unknown integration");
  const input = schemas[provider].parse(await req.json()) as Record<string, unknown>;
  const existing = ((await getCredentials(provider)) ?? {}) as Record<string, unknown>;
  // Blank secret fields keep the stored value, so admins can change one field without re-entering every secret.
  const merged: Record<string, unknown> = { ...existing };
  for (const [k, v] of Object.entries(input)) if (v !== null && v !== undefined && v !== "") merged[k] = v;
  delete merged.cachedToken;

  const result = await testIntegration(provider, merged as never);
  if (!result.ok) throw badRequest(result.message);
  const secretHints = Object.fromEntries(
    Object.entries(merged)
      .filter(([k]) => /secret|token|key|password/i.test(k) && typeof merged[k] === "string")
      .map(([k, v]) => [k, maskSecret(v as string)]),
  );
  const metadata = { ...result.metadata, hints: secretHints };
  await saveCredentials(provider, merged as never, metadata, user.id);
  await audit({ userId: user.id, action: `integration.${provider}.save`, entityType: "integration", entityId: provider, after: metadata, ...client });
  return { ok: true, message: result.message, metadata };
});

export const DELETE = route({ permission: "integrations.manage" }, async ({ params, user, client }) => {
  if (!isProvider(params.provider)) throw badRequest("Unknown integration");
  await deleteCredentials(params.provider);
  await audit({ userId: user.id, action: `integration.${params.provider}.remove`, entityType: "integration", entityId: params.provider, ...client });
  return { ok: true, message: "Disconnected. Data already imported is kept." };
});
