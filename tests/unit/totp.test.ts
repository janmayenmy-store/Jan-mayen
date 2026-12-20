/**
 * Two-factor sign-in primitives, checked against the published test vectors of RFC 4226 (HOTP) and RFC 6238 (TOTP),
 * so codes match what authenticator apps generate.
 */
import { describe, expect, it } from "vitest";
import {
  base32Decode,
  base32Encode,
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  hotp,
  looksLikeRecoveryCode,
  otpauthUri,
  totpAt,
  totpStep,
  verifyTotp,
} from "@/lib/auth/totp";

const RFC_KEY = Buffer.from("12345678901234567890", "ascii");

describe("HOTP (RFC 4226 appendix D)", () => {
  it("produces the published 6-digit values for counters 0–9", () => {
    const expected = ["755224", "287082", "359152", "969429", "338314", "254676", "287922", "162583", "399871", "520489"];
    expect(expected.map((_, i) => hotp(RFC_KEY, i))).toEqual(expected);
  });
});

describe("TOTP (RFC 6238 appendix B, SHA-1)", () => {
  it.each([
    [59, "94287082"],
    [1111111109, "07081804"],
    [1111111111, "14050471"],
    [1234567890, "89005924"],
    [2000000000, "69279037"],
    [20000000000, "65353130"],
  ])("time %i gives %s", (seconds, code) => {
    expect(hotp(RFC_KEY, totpStep(seconds * 1000), 8)).toBe(code);
  });
});

describe("base32", () => {
  it("encodes the RFC key the way authenticator apps expect", () => {
    expect(base32Encode(RFC_KEY)).toBe("GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ");
    expect(base32Decode("gezd gnbv gy3t qojq gezd gnbv gy3t qojq")).toEqual(RFC_KEY);
  });

  it("generates 160-bit secrets that round-trip", () => {
    const s = generateTotpSecret();
    expect(s).toMatch(/^[A-Z2-7]{32}$/);
    expect(base32Decode(s)).toHaveLength(20);
    expect(generateTotpSecret()).not.toBe(s);
  });
});

describe("verifyTotp", () => {
  const secret = base32Encode(RFC_KEY);
  const now = 1111111111 * 1000;
  const step = totpStep(now);

  it("accepts the current code and one step either side, and says which step matched", () => {
    expect(verifyTotp(secret, totpAt(secret, now), now)).toBe(step);
    expect(verifyTotp(secret, totpAt(secret, now - 30_000), now)).toBe(step - 1);
    expect(verifyTotp(secret, totpAt(secret, now + 30_000), now)).toBe(step + 1);
    expect(verifyTotp(secret, totpAt(secret, now).replace(/^(\d{3})/, "$1 "), now)).toBe(step);
  });

  it("rejects codes two steps away, wrong codes and anything that is not six digits", () => {
    expect(verifyTotp(secret, totpAt(secret, now - 60_000), now)).toBeNull();
    expect(verifyTotp(secret, totpAt(secret, now + 60_000), now)).toBeNull();
    const right = totpAt(secret, now);
    expect(verifyTotp(secret, right === "000000" ? "000001" : "000000", now)).toBeNull();
    expect(verifyTotp(secret, "12345", now)).toBeNull();
    expect(verifyTotp(secret, "abcdef", now)).toBeNull();
    expect(verifyTotp(secret, `${right}0`, now)).toBeNull();
  });
});

describe("otpauth URI", () => {
  it("names the issuer and account and states the algorithm, digits and period", () => {
    const uri = otpauthUri("JBSWY3DPEHPK3PXP", "aina@example.com", "JAN MAYEN ERP");
    expect(uri).toBe("otpauth://totp/JAN%20MAYEN%20ERP:aina%40example.com?secret=JBSWY3DPEHPK3PXP&issuer=JAN%20MAYEN%20ERP&algorithm=SHA1&digits=6&period=30");
  });
});

describe("recovery codes", () => {
  it("are ten distinct codes without look-alike characters", () => {
    const codes = generateRecoveryCodes();
    expect(codes).toHaveLength(10);
    expect(new Set(codes).size).toBe(10);
    for (const c of codes) expect(c).toMatch(/^[2-9A-HJKMNP-Z]{5}-[2-9A-HJKMNP-Z]{5}$/);
  });

  it("match however they are typed, and never as a 6-digit code", () => {
    const [c] = generateRecoveryCodes(1);
    expect(hashRecoveryCode(c.toLowerCase().replace("-", " "))).toBe(hashRecoveryCode(c));
    expect(hashRecoveryCode(c)).not.toContain(c.replace("-", ""));
    expect(looksLikeRecoveryCode(c)).toBe(true);
    expect(looksLikeRecoveryCode("123456")).toBe(false);
  });
});
