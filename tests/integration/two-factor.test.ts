/**
 * Phase 2 two-factor sign-in: setting it up, the code step after the password, replay and brute-force limits,
 * recovery codes, turning it off, the administrator reset, and the rule that some roles must use it.
 */
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { hashPassword } from "@/lib/auth/password";
import { totpAt } from "@/lib/auth/totp";
import { closeDb, db, schema } from "@/lib/db";
import { saveSettings } from "@/lib/settings";
import { attemptLogin } from "@/lib/services/auth-service";
import {
  adminResetTwoFactor,
  CHALLENGE_TTL_MS,
  confirmEnrolment,
  createLoginChallenge,
  disableTwoFactor,
  MAX_CODES_PER_CHALLENGE,
  regenerateRecoveryCodes,
  startEnrolment,
  twoFactorRequiredFor,
  twoFactorStatus,
  verifyLoginChallenge,
} from "@/lib/services/two-factor";
import { resetDatabase } from "../helpers/db";

vi.mock("server-only", () => ({}));
const session = vi.hoisted(() => ({
  user: null as null | Record<string, unknown>,
  created: [] as string[],
  challengeCookie: undefined as string | undefined,
}));
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => session.user,
  clientInfo: async () => ({ ip: "203.0.113.9", userAgent: "vitest" }),
  createSession: async (userId: string) => void session.created.push(userId),
  destroyOtherSessions: async () => undefined,
  setChallengeCookie: async (token: string) => void (session.challengeCookie = token),
  readChallengeCookie: async () => session.challengeCookie,
  clearChallengeCookie: async () => void (session.challengeCookie = undefined),
}));

const PASSWORD = "Correct-Horse-2026!";
// The services take a clock; start it an hour behind real time (5 s into a step) so the one route test, which uses
// the real clock, always sees a later step than the ones used here.
const T0 = Math.floor((Date.now() - 3600_000) / 30_000) * 30_000 + 5000;
let now = T0;
const clock = { now: () => now };
const IP = "203.0.113.9";
let aina = "";
let admin = "";
let secret = "";
let recovery: string[] = [];

const mkUser = async (email: string, role: "accountant" | "super_admin" | "operations") =>
  (await db().insert(schema.users).values({ email, name: email, role, passwordHash: await hashPassword(PASSWORD) }).returning())[0].id;
const userRow = async (id: string) => (await db().select().from(schema.users).where(eq(schema.users.id, id)))[0];
const clearLockout = async (id: string) => {
  await db().update(schema.users).set({ failedLoginCount: 0, lockedUntil: null }).where(eq(schema.users.id, id));
  await db().delete(schema.loginAttempts);
};
const nextStep = () => (now += 30_000);
const req = (url: string, body: unknown) =>
  new NextRequest(`https://erp.example.test${url}`, { method: "POST", body: JSON.stringify(body), headers: { "content-type": "application/json" } });

beforeAll(async () => {
  await resetDatabase();
  aina = await mkUser("aina@example.com", "accountant");
  admin = await mkUser("admin@example.com", "super_admin");
});
beforeEach(() => {
  session.created = [];
});
afterAll(closeDb);

describe("setting it up", () => {
  it("stores the secret encrypted and only turns it on once a code from the app is confirmed", async () => {
    const started = await startEnrolment(aina, clock);
    secret = started.secret;
    expect(started.uri).toContain(`secret=${secret}`);
    expect(started.qrSvg).toMatch(/^<svg/);
    let u = await userRow(aina);
    expect(u.totpEnabledAt).toBeNull();
    expect(u.totpPendingSecret).not.toContain(secret);
    // Nothing changes at sign-in until the code is confirmed.
    expect(await attemptLogin("aina@example.com", PASSWORD, IP)).toMatchObject({ ok: true, twoFactor: false });

    const wrong = totpAt(secret, now) === "000000" ? "111111" : "000000";
    await expect(confirmEnrolment(aina, wrong, {}, clock)).rejects.toThrow(/does not match/);
    const { recoveryCodes } = await confirmEnrolment(aina, totpAt(secret, now), {}, clock);
    recovery = recoveryCodes;
    expect(recovery).toHaveLength(10);
    u = await userRow(aina);
    expect(u.totpEnabledAt).not.toBeNull();
    expect(u.totpSecret).not.toContain(secret);
    expect(u.totpPendingSecret).toBeNull();
    const stored = await db().select().from(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, aina));
    expect(stored).toHaveLength(10);
    expect(stored.some((r) => recovery.some((c) => r.codeHash.includes(c.replace("-", ""))))).toBe(false);
    expect(await twoFactorStatus(aina)).toMatchObject({ enabled: true, recoveryCodesLeft: 10, required: true });
    await expect(startEnrolment(aina, clock)).rejects.toThrow(/already on/);
  });

  it("expires a QR code that was not confirmed within 15 minutes", async () => {
    const other = await mkUser("slow@example.com", "operations");
    const { secret: s } = await startEnrolment(other, clock);
    const later = { now: () => now + 16 * 60_000 };
    await expect(confirmEnrolment(other, totpAt(s, later.now()), {}, later)).rejects.toThrow(/setup has expired/);
  });

  it("is refused by the database when switched on without a secret", async () => {
    const e = await db()
      .execute(sql`UPDATE users SET totp_enabled_at = now() WHERE id = ${admin}`)
      .then(() => "no error", (err: { cause?: { message?: string } }) => err.cause?.message ?? "");
    expect(e).toMatch(/users_totp_enabled_check/);
  });
});

describe("signing in", () => {
  it("gives no session after the password alone: the code step must follow", async () => {
    const { POST } = await import("@/app/api/auth/login/route");
    const res = await POST(req("/api/auth/login", { email: "aina@example.com", password: PASSWORD }));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ ok: true, twoFactor: true });
    expect(session.created).toEqual([]);
    expect(session.challengeCookie).toBeTruthy();
    const [challenge] = await db().select().from(schema.loginChallenges).where(eq(schema.loginChallenges.userId, aina));
    expect(challenge.id).not.toBe(session.challengeCookie); // only the hash is stored

    const step = await import("@/app/api/auth/two-factor/route");
    const bad = await step.POST(req("/api/auth/two-factor", { code: totpAt(secret, Date.now() + 600_000) }));
    expect(bad.status).toBe(401);
    expect(session.created).toEqual([]);
    nextStep();
    // The route uses the real clock, so use a code for the real time here.
    const good = await step.POST(req("/api/auth/two-factor", { code: totpAt(secret, Date.now()) }));
    expect(good.status).toBe(200);
    expect(session.created).toEqual([aina]);
    expect(session.challengeCookie).toBeUndefined();
    const [log] = await db().select().from(schema.auditLogs).where(sql`${schema.auditLogs.userId} = ${aina} AND action = 'auth.login'`);
    expect(log.summary).toBe("With authenticator code");
    await db().update(schema.users).set({ totpLastStep: null }).where(eq(schema.users.id, aina));
    await clearLockout(aina);
  });

  it("accepts each authenticator code once", async () => {
    nextStep();
    const code = totpAt(secret, now);
    const first = await createLoginChallenge(aina, IP, clock);
    expect(await verifyLoginChallenge(first.token, code, IP, clock)).toMatchObject({ ok: true, factor: { method: "totp" } });
    // The challenge is used up.
    expect(await verifyLoginChallenge(first.token, code, IP, clock)).toMatchObject({ ok: false, reason: "expired" });
    const second = await createLoginChallenge(aina, IP, clock);
    expect(await verifyLoginChallenge(second.token, code, IP, clock)).toMatchObject({ ok: false, reason: "invalid" });
    nextStep();
    expect(await verifyLoginChallenge(second.token, totpAt(secret, now), IP, clock)).toMatchObject({ ok: true });
  });

  it("accepts each recovery code once and reports how many are left", async () => {
    const a = await createLoginChallenge(aina, IP, clock);
    expect(await verifyLoginChallenge(a.token, recovery[0].toLowerCase(), IP, clock)).toMatchObject({ ok: true, factor: { method: "recovery", codesLeft: 9 } });
    const b = await createLoginChallenge(aina, IP, clock);
    expect(await verifyLoginChallenge(b.token, recovery[0], IP, clock)).toMatchObject({ ok: false, reason: "invalid" });
    await clearLockout(aina);
  });

  it("closes the code step after five minutes", async () => {
    const c = await createLoginChallenge(aina, IP, clock);
    const late = { now: () => now + CHALLENGE_TTL_MS + 1000 };
    expect(await verifyLoginChallenge(c.token, totpAt(secret, late.now()), IP, late)).toMatchObject({ ok: false, reason: "expired" });
    expect(await verifyLoginChallenge(undefined, "123456", IP, clock)).toMatchObject({ ok: false, reason: "expired" });
  });

  it("locks the account after five wrong codes, and re-entering the password does not reset the count", async () => {
    await clearLockout(aina);
    nextStep();
    const wrong = totpAt(secret, now + 120_000);
    const c1 = await createLoginChallenge(aina, IP, clock);
    for (let i = 0; i < 3; i++) expect(await verifyLoginChallenge(c1.token, wrong, IP, clock)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await attemptLogin("aina@example.com", PASSWORD, IP)).toMatchObject({ ok: true, twoFactor: true });
    expect((await userRow(aina)).failedLoginCount).toBe(3);
    const c2 = await createLoginChallenge(aina, IP, clock);
    expect(await verifyLoginChallenge(c2.token, wrong, IP, clock)).toMatchObject({ reason: "invalid" });
    expect(await verifyLoginChallenge(c2.token, wrong, IP, clock)).toMatchObject({ reason: "locked" });
    expect(await attemptLogin("aina@example.com", PASSWORD, IP)).toMatchObject({ ok: false, reason: "locked" });
    await clearLockout(aina);
  });

  it("allows at most five guesses per password entry even when requests race", async () => {
    // Give the account room so the per-challenge limit, not the lockout, is what stops the guesses.
    await db().update(schema.users).set({ failedLoginCount: -100, lockedUntil: null }).where(eq(schema.users.id, aina));
    const c = await createLoginChallenge(aina, IP, clock);
    const wrong = totpAt(secret, now + 300_000);
    const results = await Promise.all(Array.from({ length: 12 }, () => verifyLoginChallenge(c.token, wrong, IP, clock)));
    const guessed = results.filter((r) => !r.ok && r.reason !== "expired");
    expect(guessed).toHaveLength(MAX_CODES_PER_CHALLENGE);
    expect(results.filter((r) => !r.ok && r.reason === "too_many")).toHaveLength(1);
    await clearLockout(aina);
  });

  it("counts wrong codes towards the per-network limit", async () => {
    await db().insert(schema.loginAttempts).values(Array.from({ length: 25 }, () => ({ email: "x@example.com", ip: "198.51.100.7", success: false })));
    const c = await createLoginChallenge(aina, "198.51.100.7", clock);
    nextStep();
    expect(await verifyLoginChallenge(c.token, totpAt(secret, now), "198.51.100.7", clock)).toMatchObject({ ok: false, reason: "rate_limited" });
    await clearLockout(aina);
  });
});

describe("managing it", () => {
  it("needs the password and a current code to create new recovery codes; the old ones stop working", async () => {
    nextStep();
    await expect(regenerateRecoveryCodes(aina, "wrong-password-1", totpAt(secret, now), {}, clock)).rejects.toThrow(/password is incorrect/);
    const { recoveryCodes } = await regenerateRecoveryCodes(aina, PASSWORD, totpAt(secret, now), {}, clock);
    const c = await createLoginChallenge(aina, IP, clock);
    expect(await verifyLoginChallenge(c.token, recovery[1], IP, clock)).toMatchObject({ ok: false, reason: "invalid" });
    expect(await verifyLoginChallenge(c.token, recoveryCodes[0], IP, clock)).toMatchObject({ ok: true });
    recovery = recoveryCodes.slice(1);
    await clearLockout(aina);
  });

  it("turns off only with the password and a code, after which the password alone signs in", async () => {
    await expect(disableTwoFactor(aina, PASSWORD, "000000", {}, clock)).rejects.toThrow(/code is incorrect/);
    await disableTwoFactor(aina, PASSWORD, recovery[0], {}, clock);
    expect(await twoFactorStatus(aina)).toMatchObject({ enabled: false, recoveryCodesLeft: 0 });
    expect(await attemptLogin("aina@example.com", PASSWORD, IP)).toMatchObject({ ok: true, twoFactor: false });
  });

  it("lets an administrator reset someone else's, signing them out, but not their own", async () => {
    const { secret: s } = await startEnrolment(aina, clock);
    nextStep();
    await confirmEnrolment(aina, totpAt(s, now), {}, clock);
    await db().insert(schema.sessions).values({ id: "session-hash-aina", userId: aina, expiresAt: new Date(Date.now() + 3600_000) });
    await adminResetTwoFactor(aina, admin);
    expect(await twoFactorStatus(aina)).toMatchObject({ enabled: false });
    expect(await db().select().from(schema.sessions).where(eq(schema.sessions.userId, aina))).toHaveLength(0);
    const [log] = await db().select().from(schema.auditLogs).where(sql`action = 'user.two_factor_reset' AND entity_id = ${aina}`);
    expect(log.userId).toBe(admin);
    await expect(adminResetTwoFactor(admin, admin)).rejects.toThrow(/cannot reset your own/);
  });
});

describe("required roles", () => {
  it("defaults to the Super Administrator, Director, Finance Manager and Accountant", async () => {
    expect(await twoFactorRequiredFor("super_admin")).toBe(true);
    expect(await twoFactorRequiredFor("accountant")).toBe(true);
    expect(await twoFactorRequiredFor("auditor")).toBe(false);
    expect(await twoFactorRequiredFor("operations")).toBe(false);
    await saveSettings("security", { twoFactorRequiredRoles: ["super_admin", "operations"] }, admin);
    expect(await twoFactorRequiredFor("accountant")).toBe(false);
    expect(await twoFactorRequiredFor("operations")).toBe(true);
    await saveSettings("security", {}, admin);
  });

  it("blocks the APIs, except the user's own account, until it is set up", async () => {
    const base = { id: aina, email: "aina@example.com", name: "Aina", role: "accountant", mustChangePassword: false, twoFactorEnabled: false, sessionId: "s", permissions: [] };
    session.user = { ...base, mustEnrolTwoFactor: true };
    const notifications = await import("@/app/api/notifications/route");
    const blocked = await notifications.GET(new NextRequest("https://erp.example.test/api/notifications"), { params: Promise.resolve({}) });
    expect(blocked.status).toBe(403);
    expect((await blocked.json()).error).toMatch(/Set up two-factor sign-in/);
    const account = await import("@/app/api/account/two-factor/route");
    const started = await account.POST(req("/api/account/two-factor", { action: "start" }), { params: Promise.resolve({}) });
    expect(started.status).toBe(200);
    expect(await started.json()).toHaveProperty("qrSvg");
    session.user = null;
  });
});
