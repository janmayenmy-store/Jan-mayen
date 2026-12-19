/**
 * Shopify Admin GraphQL client (server-side only; credentials never reach the browser).
 *
 * Authentication, in order of preference:
 *  1. Dev Dashboard app installed on the store → client-credentials grant (client ID + secret).
 *     Tokens last ~24h; the client caches them (encrypted) and refreshes them before expiry.
 *  2. Legacy admin-created custom app → static Admin API access token (shpat_…).
 *
 * Rate limits: Shopify uses a cost-based leaky bucket. The client reads `extensions.cost.throttleStatus`
 * after every call and waits when the bucket is low, and retries THROTTLED / 429 / 5xx responses with backoff.
 */
import { env } from "@/lib/env";
import { logger } from "@/lib/logger";
import { getCredentials, saveCredentials, type ShopifyCredentials } from "@/lib/integrations/credentials";

export class ShopifyError extends Error {
  constructor(
    message: string,
    public kind: "config" | "auth" | "throttled" | "http" | "graphql" | "user",
    public details?: unknown,
  ) {
    super(message);
  }
}

const SHOP_DOMAIN_RE = /^[a-z0-9][a-z0-9-]*\.myshopify\.com$/;

export function normaliseShopDomain(input: string): string {
  const d = input
    .trim()
    .toLowerCase()
    .replace(/^https?:\/\//, "")
    .replace(/\/.*$/, "");
  if (!SHOP_DOMAIN_RE.test(d)) {
    throw new ShopifyError("Enter the store's permanent domain, e.g. your-store.myshopify.com", "config");
  }
  return d;
}

type ThrottleStatus = { maximumAvailable: number; currentlyAvailable: number; restoreRate: number };
type GraphQLResponse<T> = {
  data?: T;
  errors?: { message: string; extensions?: { code?: string }; path?: (string | number)[] }[];
  extensions?: { cost?: { requestedQueryCost: number; actualQueryCost: number | null; throttleStatus: ThrottleStatus } };
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class ShopifyClient {
  private token: string | null = null;
  private tokenExpiresAt = 0;
  private lastThrottle: ThrottleStatus | null = null;
  private persistToken: boolean;
  readonly shopDomain: string;
  readonly apiVersion: string;

  constructor(
    private creds: ShopifyCredentials,
    opts: { apiVersion?: string; persistToken?: boolean } = {},
  ) {
    this.shopDomain = normaliseShopDomain(creds.shopDomain);
    this.apiVersion = opts.apiVersion ?? env().SHOPIFY_API_VERSION;
    this.persistToken = opts.persistToken ?? true;
    if (creds.cachedToken && new Date(creds.cachedToken.expiresAt).getTime() > Date.now() + 5 * 60_000) {
      this.token = creds.cachedToken.token;
      this.tokenExpiresAt = new Date(creds.cachedToken.expiresAt).getTime();
    }
  }

  get authMode(): "client_credentials" | "access_token" {
    return this.creds.clientId && this.creds.clientSecret ? "client_credentials" : "access_token";
  }

  get webhookSecret(): string | undefined {
    return this.creds.webhookSecret || this.creds.clientSecret;
  }

  private async accessToken(forceRefresh = false): Promise<string> {
    if (this.authMode === "access_token") {
      if (!this.creds.adminAccessToken) throw new ShopifyError("No Shopify access token configured", "config");
      return this.creds.adminAccessToken;
    }
    if (!forceRefresh && this.token && this.tokenExpiresAt > Date.now() + 5 * 60_000) return this.token;

    const res = await fetch(`https://${this.shopDomain}/admin/oauth/access_token`, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
      body: new URLSearchParams({
        grant_type: "client_credentials",
        client_id: this.creds.clientId!,
        client_secret: this.creds.clientSecret!,
      }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!res.ok) {
      const text = await res.text().catch(() => "");
      throw new ShopifyError(
        `Shopify rejected the app credentials (HTTP ${res.status}). Check the client ID/secret and that the app is installed on ${this.shopDomain}.`,
        "auth",
        text.slice(0, 500),
      );
    }
    const json = (await res.json()) as { access_token: string; scope?: string; expires_in?: number };
    this.token = json.access_token;
    this.tokenExpiresAt = Date.now() + (json.expires_in ?? 86_399) * 1000;
    if (this.persistToken) {
      // Cache the token so the worker and web processes don't each request a new one on every start.
      const cachedToken = { token: this.token, expiresAt: new Date(this.tokenExpiresAt).toISOString(), scope: json.scope };
      this.creds = { ...this.creds, cachedToken };
      const stored = await getCredentials("shopify");
      if (stored && stored.shopDomain === this.creds.shopDomain && stored.clientId === this.creds.clientId) {
        await saveCredentials("shopify", { ...stored, cachedToken }, await this.metadata(json.scope), null).catch((e) =>
          logger.warn("shopify.token_cache_failed", { error: String(e) }),
        );
      }
    }
    return this.token;
  }

  private async metadata(scope?: string) {
    return { shopDomain: this.shopDomain, authMode: this.authMode, scopes: scope?.split(",") ?? [] };
  }

  /** Runs one GraphQL operation with throttling, retries and typed errors. */
  async request<T>(query: string, variables: Record<string, unknown> = {}, opts: { maxAttempts?: number } = {}): Promise<T> {
    const maxAttempts = opts.maxAttempts ?? 6;
    let refreshed = false;
    for (let attempt = 1; ; attempt++) {
      await this.waitForBudget();
      const token = await this.accessToken();
      let res: Response;
      try {
        res = await fetch(`https://${this.shopDomain}/admin/api/${this.apiVersion}/graphql.json`, {
          method: "POST",
          headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token, Accept: "application/json" },
          body: JSON.stringify({ query, variables }),
          signal: AbortSignal.timeout(60_000),
        });
      } catch (err) {
        if (attempt >= maxAttempts) throw new ShopifyError(`Could not reach Shopify: ${String(err)}`, "http");
        await sleep(backoff(attempt));
        continue;
      }

      if (res.status === 401 || res.status === 403) {
        if (this.authMode === "client_credentials" && !refreshed && res.status === 401) {
          refreshed = true;
          await this.accessToken(true);
          continue;
        }
        const text = await res.text().catch(() => "");
        throw new ShopifyError(
          res.status === 403
            ? "Shopify denied access. The app is missing an access scope or protected customer data access — see the integration setup guide."
            : "Shopify rejected the access token.",
          "auth",
          text.slice(0, 500),
        );
      }
      if (res.status === 429 || res.status >= 500) {
        if (attempt >= maxAttempts) throw new ShopifyError(`Shopify returned HTTP ${res.status} after ${attempt} attempts`, res.status === 429 ? "throttled" : "http");
        const retryAfter = Number(res.headers.get("Retry-After"));
        await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? retryAfter * 1000 : backoff(attempt));
        continue;
      }
      if (!res.ok) {
        const text = await res.text().catch(() => "");
        throw new ShopifyError(`Shopify returned HTTP ${res.status}`, "http", text.slice(0, 500));
      }

      const json = (await res.json()) as GraphQLResponse<T>;
      if (json.extensions?.cost?.throttleStatus) this.lastThrottle = json.extensions.cost.throttleStatus;
      const throttled = json.errors?.some((e) => e.extensions?.code === "THROTTLED");
      if (throttled) {
        if (attempt >= maxAttempts) throw new ShopifyError("Shopify throttled the request repeatedly", "throttled");
        const cost = json.extensions?.cost;
        const wait = cost ? Math.max(1000, ((cost.requestedQueryCost - cost.throttleStatus.currentlyAvailable) / cost.throttleStatus.restoreRate) * 1000) : backoff(attempt);
        await sleep(wait);
        continue;
      }
      if (json.errors?.length) {
        throw new ShopifyError(json.errors.map((e) => e.message).join("; "), "graphql", json.errors);
      }
      if (!json.data) throw new ShopifyError("Shopify returned no data", "graphql");
      return json.data;
    }
  }

  /** Keeps ~20% of the bucket in reserve so webhooks and manual actions are not starved by bulk syncs. */
  private async waitForBudget() {
    const t = this.lastThrottle;
    if (!t) return;
    const reserve = t.maximumAvailable * 0.2;
    if (t.currentlyAvailable < reserve) {
      const ms = ((reserve - t.currentlyAvailable) / t.restoreRate) * 1000;
      await sleep(Math.min(ms, 10_000));
      this.lastThrottle = { ...t, currentlyAvailable: reserve };
    }
  }

  /** Iterates a connection page by page. `select` returns the connection from the response. */
  async *paginate<TResp, TNode>(
    query: string,
    variables: Record<string, unknown>,
    select: (data: TResp) => { pageInfo: { hasNextPage: boolean; endCursor: string | null }; nodes: TNode[] } | null | undefined,
  ): AsyncGenerator<TNode[]> {
    let after: string | null = (variables.after as string | null) ?? null;
    for (;;) {
      const data = await this.request<TResp>(query, { ...variables, after });
      const conn = select(data);
      if (!conn) return;
      yield conn.nodes;
      if (!conn.pageInfo.hasNextPage || !conn.pageInfo.endCursor) return;
      after = conn.pageInfo.endCursor;
    }
  }
}

function backoff(attempt: number) {
  return Math.min(30_000, 500 * 2 ** (attempt - 1)) + Math.floor(Math.random() * 250);
}

let cached: { key: string; client: ShopifyClient } | null = null;
let override: ShopifyClient | null = null;

/** Test hook: route all Shopify calls through a stand-in client (used by the integration test suite only). */
export function setShopifyClientOverride(client: ShopifyClient | null) {
  override = client;
}

/** Returns a client for the configured store, or null if Shopify is not connected yet. */
export async function getShopifyClient(): Promise<ShopifyClient | null> {
  if (override) return override;
  const creds = await getCredentials("shopify");
  if (!creds) return null;
  const key = `${creds.shopDomain}|${creds.clientId ?? ""}|${creds.adminAccessToken ? "t" : ""}`;
  if (cached?.key === key) return cached.client;
  cached = { key, client: new ShopifyClient(creds) };
  return cached.client;
}

export async function requireShopifyClient(): Promise<ShopifyClient> {
  const c = await getShopifyClient();
  if (!c) throw new ShopifyError("Shopify is not connected. Add the store credentials in Settings → Integrations.", "config");
  return c;
}

export function resetShopifyClientCache() {
  cached = null;
}
