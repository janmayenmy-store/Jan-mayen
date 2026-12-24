/**
 * The client's IP address as seen by the reverse proxy in front of the ERP.
 *
 * X-Forwarded-For is a list that each proxy appends to; only the entries added by our own proxies can be trusted.
 * The leftmost entries are whatever the client sent, so trusting them would let anyone pick an address, slip past
 * the sign-in rate limit and write a false IP into the audit log. With `hops` trusted proxies in front of the app
 * (1 for the bundled Caddy, or nginx with $proxy_add_x_forwarded_for), the client is the entry `hops` from the right.
 */
export function clientIpFrom(forwardedFor: string | null, realIp: string | null, hops: number): string | null {
  const entries = (forwardedFor ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (hops > 0 && entries.length) return entries[Math.max(0, entries.length - hops)].slice(0, 64);
  return realIp?.trim().slice(0, 64) || null;
}
