import { after, NextResponse, type NextRequest } from "next/server";
import { getCredentials } from "@/lib/integrations/credentials";
import { normaliseShopDomain } from "@/lib/integrations/shopify/client";
import { processWebhookEvent, storeWebhook, verifyShopifyHmac } from "@/lib/integrations/shopify/webhooks";
import { logger } from "@/lib/logger";

/**
 * Shopify webhook receiver. Public (no session), authenticated by HMAC over the raw body.
 * Responds within milliseconds; processing happens after the response and is retried by the worker.
 */
export async function POST(req: NextRequest) {
  const raw = await req.text();
  const creds = await getCredentials("shopify");
  const secret = creds?.webhookSecret || creds?.clientSecret;
  if (!creds || !verifyShopifyHmac(raw, req.headers.get("x-shopify-hmac-sha256"), secret)) {
    logger.warn("shopify.webhook_rejected", { reason: "hmac", topic: req.headers.get("x-shopify-topic") });
    return NextResponse.json({ error: "Invalid signature" }, { status: 401 });
  }
  const shop = req.headers.get("x-shopify-shop-domain");
  if (shop && normaliseShopDomain(creds.shopDomain) !== shop.toLowerCase()) {
    return NextResponse.json({ error: "Unknown shop" }, { status: 401 });
  }
  const topic = req.headers.get("x-shopify-topic") ?? "unknown";
  const deliveryId = req.headers.get("x-shopify-webhook-id") ?? req.headers.get("x-shopify-event-id");
  if (!deliveryId) return NextResponse.json({ error: "Missing webhook id" }, { status: 400 });

  let payload: unknown;
  try {
    payload = JSON.parse(raw);
  } catch {
    return NextResponse.json({ error: "Invalid JSON" }, { status: 400 });
  }
  const id = await storeWebhook({ deliveryId, topic, shopDomain: shop, payload });
  if (id) after(() => processWebhookEvent(id).catch((e) => logger.error("shopify.webhook_after_failed", { id, error: String(e) })));
  return NextResponse.json({ ok: true, duplicate: id === null });
}
