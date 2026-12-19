/**
 * Buffer GraphQL API client (https://api.buffer.com/graphql, Bearer API key).
 * Buffer applies stacked rate limits (15 min / 24 h / 30 days) and answers 429 with Retry-After;
 * calls are made one at a time and retried once after the advised wait (capped).
 */
import { getCredentials, type BufferCredentials } from "@/lib/integrations/credentials";

export class BufferError extends Error {
  constructor(
    message: string,
    public kind: "config" | "auth" | "rate_limited" | "http" | "graphql",
    public retryAfterSeconds?: number,
  ) {
    super(message);
  }
}

const ENDPOINT = "https://api.buffer.com/graphql";
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export class BufferClient {
  constructor(private creds: BufferCredentials) {
    if (!creds.apiKey || /[^\x20-\x7E]/.test(creds.apiKey)) throw new BufferError("Enter a valid Buffer API key", "config");
  }

  get organizationId() {
    return this.creds.organizationId;
  }

  async request<T>(query: string, variables: Record<string, unknown> = {}, attempt = 1): Promise<T> {
    let res: Response;
    try {
      res = await fetch(ENDPOINT, {
        method: "POST",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${this.creds.apiKey}`, "x-buffer-client-name": "jan-mayen-erp" },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(30_000),
      });
    } catch (err) {
      if (attempt < 3) {
        await sleep(1000 * attempt);
        return this.request(query, variables, attempt + 1);
      }
      throw new BufferError(`Could not reach Buffer: ${String(err)}`, "http");
    }
    if (res.status === 401 || res.status === 403) throw new BufferError("Buffer rejected the API key. Create a new key at publish.buffer.com/settings/api.", "auth");
    if (res.status === 429) {
      const ra = Number(res.headers.get("retry-after"));
      const wait = Number.isFinite(ra) && ra > 0 ? ra : 60;
      if (attempt < 2 && wait <= 120) {
        await sleep(wait * 1000);
        return this.request(query, variables, attempt + 1);
      }
      throw new BufferError(`Buffer rate limit reached. Retry in about ${Math.ceil(wait / 60)} minute(s).`, "rate_limited", wait);
    }
    if (res.status >= 500 && attempt < 3) {
      await sleep(2000 * attempt);
      return this.request(query, variables, attempt + 1);
    }
    const json = (await res.json().catch(() => null)) as { data?: T; errors?: { message: string; extensions?: { code?: string } }[] } | null;
    if (!res.ok && !json) throw new BufferError(`Buffer returned HTTP ${res.status}`, "http");
    if (json?.errors?.length) {
      const unauth = json.errors.some((e) => /UNAUTHENTICATED|FORBIDDEN/i.test(e.extensions?.code ?? ""));
      throw new BufferError(json.errors.map((e) => e.message).join("; "), unauth ? "auth" : "graphql");
    }
    if (!json?.data) throw new BufferError("Buffer returned no data", "graphql");
    return json.data;
  }
}

export async function requireBufferClient(): Promise<BufferClient> {
  const creds = await getCredentials("buffer");
  if (!creds) throw new BufferError("Buffer is not connected. Add an API key in Settings → Integrations.", "config");
  return new BufferClient(creds);
}

export const ACCOUNT_QUERY = /* GraphQL */ `
  query Account {
    account {
      id
      timezone
      organizations { id name }
    }
  }
`;

export const CHANNELS_QUERY = /* GraphQL */ `
  query Channels($input: ChannelsInput!) {
    channels(input: $input) {
      id
      name
      displayName
      service
      type
      avatar
      timezone
      isDisconnected
      isLocked
      organizationId
    }
  }
`;

export const POSTS_QUERY = /* GraphQL */ `
  query Posts($after: String, $first: Int, $input: PostsInput!) {
    posts(after: $after, first: $first, input: $input) {
      pageInfo { hasNextPage endCursor }
      edges {
        node {
          id
          status
          text
          via
          channelId
          channelService
          dueAt
          sentAt
          createdAt
          updatedAt
          externalLink
          schedulingType
          tags { id name }
          assets { type mimeType }
          metadata {
            __typename
            ... on InstagramPostMetadata { instagramType: type }
            ... on FacebookPostMetadata { facebookType: type }
            ... on TiktokPostMetadata { tiktokType: type }
            ... on ThreadsPostMetadata { threadsType: type }
            ... on LinkedInPostMetadata { linkedinType: type }
            ... on PinterestPostMetadata { pinterestType: type }
            ... on YoutubePostMetadata { youtubeType: type }
          }
          metrics { type name value unit }
          metricsUpdatedAt
        }
      }
    }
  }
`;

export const AGGREGATED_METRICS_QUERY = /* GraphQL */ `
  query AggregatedPostMetrics($input: AggregatedPostMetricsInput!) {
    aggregatedPostMetrics(input: $input) {
      metrics { type name value unit description }
      metricsUpdatedAt
    }
  }
`;
