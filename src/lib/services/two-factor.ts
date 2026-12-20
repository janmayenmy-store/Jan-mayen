import { and, eq, gt, isNull, lt, sql } from "drizzle-orm";
import QRCode from "qrcode";
import { audit } from "@/lib/audit";
import { verifyPassword } from "@/lib/auth/password";
import {
  generateRecoveryCodes,
  generateTotpSecret,
  hashRecoveryCode,
  looksLikeRecoveryCode,
  otpauthUri,
  verifyTotp,
} from "@/lib/auth/totp";
import { decryptJson, encryptJson, randomToken, sha256 } from "@/lib/crypto";
import { db, schema, type DbOrTx } from "@/lib/db";
import type { Role } from "@/lib/db/schema";
import { DomainError } from "@/lib/errors";
import { getSettings } from "@/lib/settings";
import { ipRateLimited, MAX_FAILED_PER_ACCOUNT, LOCK_MS, recordLoginAttempt } from "./auth-service";

/** How long the code step stays open after a correct password. */
export const CHALLENGE_TTL_MS = 5 * 60 * 1000;
/** Codes allowed per password entry; after that the password must be entered again. */
export const MAX_CODES_PER_CHALLENGE = 5;
/** A secret shown for setup must be confirmed within this time. */
const PENDING_TTL_MS = 15 * 60 * 1000;

export type Clock = { now: () => number };
const systemClock: Clock = { now: () => Date.now() };

export async function twoFactorRequiredFor(role: Role, tx?: DbOrTx): Promise<boolean> {
  const s = await getSettings("security", tx);
  return s.twoFactorRequiredRoles.includes(role);
}

export async function twoFactorStatus(userId: string) {
  const [u] = await db()
    .select({ role: schema.users.role, enabledAt: schema.users.totpEnabledAt })
    .from(schema.users)
    .where(eq(schema.users.id, userId));
  const [{ left }] = await db()
    .select({ left: sql<number>`count(*)::int` })
    .from(schema.userRecoveryCodes)
    .where(and(eq(schema.userRecoveryCodes.userId, userId), isNull(schema.userRecoveryCodes.usedAt)));
  return { enabled: !!u?.enabledAt, enabledAt: u?.enabledAt ?? null, recoveryCodesLeft: left, required: u ? await twoFactorRequiredFor(u.role) : false };
}

async function issuerName() {
  const company = await getSettings("company");
  return `${company.brandName || "JAN MAYEN"} ERP`;
}

/** Creates a new secret for the user to scan. Nothing changes at sign-in until a code from it is confirmed. */
export async function startEnrolment(userId: string, clock: Clock = systemClock) {
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u) throw new DomainError("User not found");
  if (u.totpEnabledAt) throw new DomainError("Two-factor sign-in is already on. Turn it off first to move it to a new device.");
  const secret = generateTotpSecret();
  await db()
    .update(schema.users)
    .set({ totpPendingSecret: encryptJson(secret), totpPendingAt: new Date(clock.now()), updatedAt: new Date() })
    .where(eq(schema.users.id, userId));
  const uri = otpauthUri(secret, u.email, await issuerName());
  const qrSvg = await QRCode.toString(uri, { type: "svg", errorCorrectionLevel: "M", margin: 1 });
  return { secret, uri, qrSvg };
}

async function insertRecoveryCodes(tx: DbOrTx, userId: string): Promise<string[]> {
  const codes = generateRecoveryCodes();
  await tx.delete(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, userId));
  await tx.insert(schema.userRecoveryCodes).values(codes.map((c) => ({ userId, codeHash: hashRecoveryCode(c) })));
  return codes;
}

/** Confirms the scanned secret with a code from the app, turns two-factor on and returns the recovery codes (shown once). */
export async function confirmEnrolment(userId: string, code: string, meta: { ip?: string | null; userAgent?: string | null } = {}, clock: Clock = systemClock) {
  return db().transaction(async (tx) => {
    const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, userId)).for("update");
    if (!u) throw new DomainError("User not found");
    if (u.totpEnabledAt) throw new DomainError("Two-factor sign-in is already on.");
    if (!u.totpPendingSecret || !u.totpPendingAt || clock.now() - u.totpPendingAt.getTime() > PENDING_TTL_MS) {
      throw new DomainError("The setup has expired. Start again to get a new QR code.");
    }
    const secret = decryptJson<string>(u.totpPendingSecret);
    const step = verifyTotp(secret, code, clock.now());
    if (step === null) throw new DomainError("That code does not match. Check the time on your phone is set automatically, then enter the current code.");
    await tx
      .update(schema.users)
      .set({ totpSecret: u.totpPendingSecret, totpEnabledAt: new Date(clock.now()), totpLastStep: step, totpPendingSecret: null, totpPendingAt: null, updatedAt: new Date() })
      .where(eq(schema.users.id, userId));
    const codes = await insertRecoveryCodes(tx, userId);
    await audit({ userId, action: "auth.two_factor_enabled", entityType: "user", entityId: userId, ...meta }, tx);
    return { recoveryCodes: codes };
  });
}

type SecondFactor = { method: "totp" } | { method: "recovery"; codesLeft: number };

/**
 * Checks an authenticator code or a recovery code for a user with two-factor on. A TOTP code is accepted only for a
 * step later than the last one used, and a recovery code only once; both checks are single atomic updates, so two
 * requests racing with the same code cannot both succeed.
 */
export async function checkSecondFactor(tx: DbOrTx, userId: string, code: string, clock: Clock = systemClock): Promise<SecondFactor | null> {
  const [u] = await tx.select({ secret: schema.users.totpSecret }).from(schema.users).where(eq(schema.users.id, userId));
  if (!u?.secret) return null;
  const trimmed = code.trim();
  if (/^\d{3}\s?\d{3}$/.test(trimmed)) {
    const step = verifyTotp(decryptJson<string>(u.secret), trimmed, clock.now());
    if (step === null) return null;
    const won = await tx
      .update(schema.users)
      .set({ totpLastStep: step })
      .where(and(eq(schema.users.id, userId), sql`(${schema.users.totpLastStep} IS NULL OR ${schema.users.totpLastStep} < ${step})`))
      .returning({ id: schema.users.id });
    return won.length ? { method: "totp" } : null;
  }
  if (!looksLikeRecoveryCode(trimmed)) return null;
  const used = await tx
    .update(schema.userRecoveryCodes)
    .set({ usedAt: new Date(clock.now()) })
    .where(and(eq(schema.userRecoveryCodes.userId, userId), eq(schema.userRecoveryCodes.codeHash, hashRecoveryCode(trimmed)), isNull(schema.userRecoveryCodes.usedAt)))
    .returning({ id: schema.userRecoveryCodes.id });
  if (!used.length) return null;
  const [{ left }] = await tx
    .select({ left: sql<number>`count(*)::int` })
    .from(schema.userRecoveryCodes)
    .where(and(eq(schema.userRecoveryCodes.userId, userId), isNull(schema.userRecoveryCodes.usedAt)));
  return { method: "recovery", codesLeft: left };
}

async function requirePasswordAndCode(tx: DbOrTx, userId: string, password: string, code: string, clock: Clock) {
  const [u] = await tx.select().from(schema.users).where(eq(schema.users.id, userId));
  if (!u) throw new DomainError("User not found");
  if (!u.totpEnabledAt) throw new DomainError("Two-factor sign-in is not on.");
  if (!(await verifyPassword(password, u.passwordHash))) throw new DomainError("Your password is incorrect.");
  const factor = await checkSecondFactor(tx, userId, code, clock);
  if (!factor) throw new DomainError("The code is incorrect or has already been used.");
  return u;
}

/** Turns two-factor off for yourself (password and a current code needed). A required role is asked to set it up again. */
export async function disableTwoFactor(userId: string, password: string, code: string, meta: { ip?: string | null; userAgent?: string | null } = {}, clock: Clock = systemClock) {
  return db().transaction(async (tx) => {
    await requirePasswordAndCode(tx, userId, password, code, clock);
    await clearTwoFactor(tx, userId);
    await audit({ userId, action: "auth.two_factor_disabled", entityType: "user", entityId: userId, ...meta }, tx);
  });
}

export async function regenerateRecoveryCodes(userId: string, password: string, code: string, meta: { ip?: string | null; userAgent?: string | null } = {}, clock: Clock = systemClock) {
  return db().transaction(async (tx) => {
    await requirePasswordAndCode(tx, userId, password, code, clock);
    const codes = await insertRecoveryCodes(tx, userId);
    await audit({ userId, action: "auth.recovery_codes_regenerated", entityType: "user", entityId: userId, ...meta }, tx);
    return { recoveryCodes: codes };
  });
}

async function clearTwoFactor(tx: DbOrTx, userId: string) {
  await tx
    .update(schema.users)
    .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpPendingSecret: null, totpPendingAt: null, updatedAt: new Date() })
    .where(eq(schema.users.id, userId));
  await tx.delete(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, userId));
  await tx.delete(schema.loginChallenges).where(eq(schema.loginChallenges.userId, userId));
}

/** For a user who lost their phone and recovery codes: an administrator clears two-factor so they can set it up again. */
export async function adminResetTwoFactor(targetUserId: string, actorId: string, meta: { ip?: string | null; userAgent?: string | null } = {}) {
  if (targetUserId === actorId) throw new DomainError("You cannot reset your own two-factor sign-in. Use a recovery code, or ask another administrator.");
  return db().transaction(async (tx) => {
    const [u] = await tx.select({ email: schema.users.email, enabledAt: schema.users.totpEnabledAt }).from(schema.users).where(eq(schema.users.id, targetUserId));
    if (!u) throw new DomainError("User not found");
    if (!u.enabledAt) throw new DomainError("This user has not turned on two-factor sign-in.");
    await clearTwoFactor(tx, targetUserId);
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, targetUserId));
    await audit({ userId: actorId, action: "user.two_factor_reset", entityType: "user", entityId: targetUserId, summary: `Two-factor sign-in reset for ${u.email}`, ...meta }, tx);
  });
}

/* ─────────────── The code step of sign-in ─────────────── */

/** Called after a correct password for a user with two-factor on. Returns the raw token for the httpOnly cookie. */
export async function createLoginChallenge(userId: string, ip: string | null, clock: Clock = systemClock) {
  const token = randomToken(32);
  await db().delete(schema.loginChallenges).where(eq(schema.loginChallenges.userId, userId));
  await db()
    .insert(schema.loginChallenges)
    .values({ id: sha256(token), userId, ip, expiresAt: new Date(clock.now() + CHALLENGE_TTL_MS) });
  return { token, expiresAt: new Date(clock.now() + CHALLENGE_TTL_MS) };
}

export type ChallengeResult =
  | { ok: true; userId: string; factor: SecondFactor }
  | { ok: false; reason: "expired" | "invalid" | "too_many" | "locked" | "inactive" | "rate_limited"; userId?: string };

/**
 * Verifies the code step. Each attempt is reserved atomically before the code is checked, so a challenge allows at
 * most MAX_CODES_PER_CHALLENGE guesses however many requests arrive at once. Wrong codes also count towards the
 * account lockout and the per-network limit, and a correct password does not reset that count for these users,
 * so re-entering the password does not buy more guesses.
 */
export async function verifyLoginChallenge(token: string | undefined, code: string, ip: string | null, clock: Clock = systemClock): Promise<ChallengeResult> {
  if (!token) return { ok: false, reason: "expired" };
  if (await ipRateLimited(ip)) return { ok: false, reason: "rate_limited" };
  const id = sha256(token);
  const now = new Date(clock.now());
  const [reserved] = await db()
    .update(schema.loginChallenges)
    .set({ attempts: sql`${schema.loginChallenges.attempts} + 1` })
    .where(and(eq(schema.loginChallenges.id, id), gt(schema.loginChallenges.expiresAt, now), lt(schema.loginChallenges.attempts, MAX_CODES_PER_CHALLENGE)))
    .returning({ userId: schema.loginChallenges.userId, attempts: schema.loginChallenges.attempts });
  if (!reserved) {
    await db().delete(schema.loginChallenges).where(eq(schema.loginChallenges.id, id));
    return { ok: false, reason: "expired" };
  }
  const [u] = await db().select().from(schema.users).where(eq(schema.users.id, reserved.userId));
  if (!u || !u.isActive) {
    await db().delete(schema.loginChallenges).where(eq(schema.loginChallenges.id, id));
    return { ok: false, reason: "inactive", userId: reserved.userId };
  }
  // Lockouts are wall-clock, as at the password step; the injected clock only moves code steps and expiry.
  if (u.lockedUntil && u.lockedUntil > new Date()) {
    await db().delete(schema.loginChallenges).where(eq(schema.loginChallenges.id, id));
    return { ok: false, reason: "locked", userId: u.id };
  }

  const factor = await db().transaction((tx) => checkSecondFactor(tx, u.id, code, clock));
  if (!factor) {
    const lockUntil = new Date(Date.now() + LOCK_MS);
    const [counted] = await db()
      .update(schema.users)
      .set({
        failedLoginCount: sql`${schema.users.failedLoginCount} + 1`,
        lockedUntil: sql`CASE WHEN ${schema.users.failedLoginCount} + 1 >= ${MAX_FAILED_PER_ACCOUNT} THEN ${lockUntil.toISOString()}::timestamptz ELSE ${schema.users.lockedUntil} END`,
      })
      .where(eq(schema.users.id, u.id))
      .returning({ failed: schema.users.failedLoginCount });
    const lock = counted.failed >= MAX_FAILED_PER_ACCOUNT;
    await recordLoginAttempt(u.email, ip, false);
    const exhausted = reserved.attempts >= MAX_CODES_PER_CHALLENGE;
    if (lock || exhausted) await db().delete(schema.loginChallenges).where(eq(schema.loginChallenges.id, id));
    return { ok: false, reason: lock ? "locked" : exhausted ? "too_many" : "invalid", userId: u.id };
  }

  await db().delete(schema.loginChallenges).where(eq(schema.loginChallenges.id, id));
  await db().update(schema.users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: now }).where(eq(schema.users.id, u.id));
  await recordLoginAttempt(u.email, ip, true);
  return { ok: true, userId: u.id, factor };
}
