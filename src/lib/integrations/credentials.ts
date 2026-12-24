import { eq } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { decryptJson, encryptJson } from "@/lib/crypto";

export type ShopifyCredentials = {
  /** Permanent store domain, e.g. "abcd12-xy.myshopify.com". */
  shopDomain: string;
  /** Dev Dashboard app (client-credentials grant): recommended for new setups. */
  clientId?: string;
  clientSecret?: string;
  /** Legacy admin-created custom app access token (shpat_...), for stores that already have one. */
  adminAccessToken?: string;
  /** Secret used to verify webhook HMACs. Defaults to clientSecret. */
  webhookSecret?: string;
  /** Cached client-credentials token. */
  cachedToken?: { token: string; expiresAt: string; scope?: string };
};

export type BufferCredentials = { apiKey: string; organizationId?: string };
export type AnthropicCredentials = { apiKey: string };
export type SmtpCredentials = { host: string; port: number; secure: boolean; user?: string; password?: string; from: string };
/** LHDN MyInvois ERP system credentials, registered by the company in the MyInvois portal (one set per environment). */
export type MyInvoisCredentials = { clientId: string; clientSecret: string };

type Map = {
  shopify: ShopifyCredentials;
  buffer: BufferCredentials;
  anthropic: AnthropicCredentials;
  smtp: SmtpCredentials;
  myinvois_sandbox: MyInvoisCredentials;
  myinvois_production: MyInvoisCredentials;
};
export type Provider = keyof Map;

export async function getCredentials<P extends Provider>(provider: P): Promise<Map[P] | null> {
  const [row] = await db().select().from(schema.integrationCredentials).where(eq(schema.integrationCredentials.provider, provider)).limit(1);
  if (!row) return fallbackFromEnv(provider);
  return decryptJson<Map[P]>(row.encryptedPayload);
}

export async function saveCredentials<P extends Provider>(provider: P, value: Map[P], metadata: Record<string, unknown>, userId: string | null) {
  const encryptedPayload = encryptJson(value);
  await db()
    .insert(schema.integrationCredentials)
    .values({ provider, encryptedPayload, metadata, updatedBy: userId })
    .onConflictDoUpdate({
      target: schema.integrationCredentials.provider,
      set: { encryptedPayload, metadata, updatedAt: new Date(), updatedBy: userId },
    });
}

export async function deleteCredentials(provider: Provider) {
  await db().delete(schema.integrationCredentials).where(eq(schema.integrationCredentials.provider, provider));
}

export async function credentialMetadata() {
  const rows = await db()
    .select({ provider: schema.integrationCredentials.provider, metadata: schema.integrationCredentials.metadata, updatedAt: schema.integrationCredentials.updatedAt })
    .from(schema.integrationCredentials);
  const out: Partial<Record<Provider, { metadata: Record<string, unknown>; updatedAt: Date; source: "database" | "environment" }>> = {};
  for (const r of rows) out[r.provider as Provider] = { metadata: r.metadata as Record<string, unknown>, updatedAt: r.updatedAt, source: "database" };
  for (const p of ["shopify", "buffer", "anthropic", "smtp", "myinvois_sandbox", "myinvois_production"] as Provider[]) {
    if (!out[p] && fallbackFromEnv(p)) out[p] = { metadata: { configuredVia: "environment variables" }, updatedAt: new Date(0), source: "environment" };
  }
  return out;
}

/** Credentials may also be supplied as environment variables (useful for container secrets). */
function fallbackFromEnv<P extends Provider>(provider: P): Map[P] | null {
  const e = process.env;
  if (provider === "shopify" && e.SHOPIFY_SHOP_DOMAIN && ((e.SHOPIFY_CLIENT_ID && e.SHOPIFY_CLIENT_SECRET) || e.SHOPIFY_ADMIN_ACCESS_TOKEN)) {
    return {
      shopDomain: e.SHOPIFY_SHOP_DOMAIN,
      clientId: e.SHOPIFY_CLIENT_ID,
      clientSecret: e.SHOPIFY_CLIENT_SECRET,
      adminAccessToken: e.SHOPIFY_ADMIN_ACCESS_TOKEN,
      webhookSecret: e.SHOPIFY_WEBHOOK_SECRET,
    } as Map[P];
  }
  if (provider === "buffer" && e.BUFFER_API_KEY) return { apiKey: e.BUFFER_API_KEY, organizationId: e.BUFFER_ORGANIZATION_ID } as Map[P];
  if (provider === "anthropic" && e.ANTHROPIC_API_KEY) return { apiKey: e.ANTHROPIC_API_KEY } as Map[P];
  if (provider === "myinvois_sandbox" && e.MYINVOIS_SANDBOX_CLIENT_ID && e.MYINVOIS_SANDBOX_CLIENT_SECRET) {
    return { clientId: e.MYINVOIS_SANDBOX_CLIENT_ID, clientSecret: e.MYINVOIS_SANDBOX_CLIENT_SECRET } as Map[P];
  }
  if (provider === "myinvois_production" && e.MYINVOIS_CLIENT_ID && e.MYINVOIS_CLIENT_SECRET) {
    return { clientId: e.MYINVOIS_CLIENT_ID, clientSecret: e.MYINVOIS_CLIENT_SECRET } as Map[P];
  }
  if (provider === "smtp" && e.SMTP_HOST && e.SMTP_FROM) {
    return { host: e.SMTP_HOST, port: Number(e.SMTP_PORT ?? 587), secure: e.SMTP_SECURE === "true", user: e.SMTP_USER, password: e.SMTP_PASSWORD, from: e.SMTP_FROM } as Map[P];
  }
  return null;
}
