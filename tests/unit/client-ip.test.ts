import { describe, expect, it } from "vitest";
import { clientIpFrom } from "@/lib/auth/client-ip";

describe("clientIpFrom", () => {
  it("takes the address the trusted proxy added, not one the client sent", () => {
    // The client sent "X-Forwarded-For: 6.6.6.6"; the proxy appended the real address.
    expect(clientIpFrom("6.6.6.6, 203.0.113.7", null, 1)).toBe("203.0.113.7");
    expect(clientIpFrom("203.0.113.7", null, 1)).toBe("203.0.113.7");
  });
  it("counts back one entry per trusted proxy", () => {
    // Load balancer then nginx: the entry before the load balancer's own is the client.
    expect(clientIpFrom("6.6.6.6, 203.0.113.7, 10.0.0.5", null, 2)).toBe("203.0.113.7");
    expect(clientIpFrom("203.0.113.7", null, 3)).toBe("203.0.113.7");
  });
  it("falls back to X-Real-IP, or nothing, without a forwarded list or with no trusted proxies", () => {
    expect(clientIpFrom(null, "198.51.100.2", 1)).toBe("198.51.100.2");
    expect(clientIpFrom("6.6.6.6", "198.51.100.2", 0)).toBe("198.51.100.2");
    expect(clientIpFrom(" , ", null, 1)).toBeNull();
  });
});
