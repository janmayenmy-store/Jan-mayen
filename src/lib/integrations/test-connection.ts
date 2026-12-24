/** Verifies integration credentials before they are saved, returning non-secret metadata for display. */
import type { AnthropicCredentials, BufferCredentials, MyInvoisCredentials, Provider, ShopifyCredentials, SmtpCredentials } from "./credentials";
import { MyInvoisClient } from "./myinvois/client";
import { normaliseShopDomain, resetShopifyClientCache, ShopifyClient } from "./shopify/client";
import { SHOP_QUERY } from "./shopify/queries";
import { ACCOUNT_QUERY, BufferClient } from "./buffer/client";

type Result = { ok: true; message: string; metadata: Record<string, unknown> } | { ok: false; message: string };

export async function testIntegration(provider: Provider, creds: ShopifyCredentials | BufferCredentials | AnthropicCredentials | SmtpCredentials | MyInvoisCredentials): Promise<Result> {
  try {
    if (provider === "shopify") return await testShopify(creds as ShopifyCredentials);
    if (provider === "buffer") return await testBuffer(creds as BufferCredentials);
    if (provider === "anthropic") return await testAnthropic(creds as AnthropicCredentials);
    if (provider === "myinvois_sandbox" || provider === "myinvois_production") return await testMyInvois(provider === "myinvois_sandbox" ? "sandbox" : "production", creds as MyInvoisCredentials);
    return await testSmtp(creds as SmtpCredentials);
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

async function testShopify(c: ShopifyCredentials): Promise<Result> {
  c.shopDomain = normaliseShopDomain(c.shopDomain);
  if (!(c.clientId && c.clientSecret) && !c.adminAccessToken) {
    return { ok: false, message: "Enter the app's client ID and client secret (Dev Dashboard app), or a legacy Admin API access token." };
  }
  const client = new ShopifyClient(c, { persistToken: false });
  const data = await client.request<{ shop: { name: string; myshopifyDomain: string; currencyCode: string; ianaTimezone: string; plan: { publicDisplayName: string } }; locations: { nodes: unknown[] } }>(SHOP_QUERY);
  resetShopifyClientCache();
  const warn = data.shop.currencyCode !== "MYR" ? ` Note: the store currency is ${data.shop.currencyCode}; the ERP reports in MYR.` : "";
  return {
    ok: true,
    message: `Connected to ${data.shop.name} (${data.shop.myshopifyDomain}).${warn}`,
    metadata: {
      shopDomain: data.shop.myshopifyDomain,
      shopName: data.shop.name,
      plan: data.shop.plan.publicDisplayName,
      currency: data.shop.currencyCode,
      timezone: data.shop.ianaTimezone,
      locations: data.locations.nodes.length,
      authMode: client.authMode,
      webhookSecretSet: Boolean(c.webhookSecret || c.clientSecret),
    },
  };
}

async function testBuffer(c: BufferCredentials): Promise<Result> {
  const client = new BufferClient(c);
  const data = await client.request<{ account: { id: string; timezone: string | null; organizations: { id: string; name: string }[] } }>(ACCOUNT_QUERY);
  const orgs = data.account.organizations;
  if (!orgs.length) return { ok: false, message: "This Buffer account has no organization." };
  let org = c.organizationId ? orgs.find((o) => o.id === c.organizationId) : undefined;
  if (!org && orgs.length === 1) org = orgs[0];
  if (!org) return { ok: false, message: `Choose an organization ID: ${orgs.map((o) => `${o.name} (${o.id})`).join(", ")}` };
  c.organizationId = org.id;
  return { ok: true, message: `Connected to Buffer organization “${org.name}”.`, metadata: { organizationId: org.id, organizationName: org.name, timezone: data.account.timezone } };
}

async function testAnthropic(c: AnthropicCredentials): Promise<Result> {
  if (!c.apiKey) return { ok: false, message: "Enter an API key" };
  const { default: Anthropic } = await import("@anthropic-ai/sdk");
  const client = new Anthropic({ apiKey: c.apiKey });
  await client.models.list({ limit: 1 });
  return { ok: true, message: "Anthropic API key accepted.", metadata: {} };
}

async function testSmtp(c: SmtpCredentials): Promise<Result> {
  const nodemailer = await import("nodemailer");
  const transport = nodemailer.createTransport({ host: c.host, port: c.port, secure: c.secure, auth: c.user ? { user: c.user, pass: c.password } : undefined });
  await transport.verify();
  return { ok: true, message: `SMTP server ${c.host}:${c.port} accepted the connection.`, metadata: { host: c.host, port: c.port, from: c.from } };
}

/** Logs in to MyInvois: proves the client ID and secret without sending any document. */
async function testMyInvois(environment: "sandbox" | "production", c: MyInvoisCredentials): Promise<Result> {
  if (!c.clientId || !c.clientSecret) return { ok: false, message: "Enter the client ID and client secret from the MyInvois portal (ERP system registration)." };
  const client = new MyInvoisClient(environment, c);
  await client.token(true);
  return { ok: true, message: `Logged in to MyInvois ${environment === "sandbox" ? "sandbox (pre-production)" : "production"}.`, metadata: { environment, clientId: c.clientId } };
}
