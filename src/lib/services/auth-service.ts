import { and, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";

const WINDOW_MS = 15 * 60 * 1000;
export const MAX_FAILED_PER_ACCOUNT = 5;
const MAX_FAILED_PER_IP = 25;
export const LOCK_MS = 15 * 60 * 1000;

export type LoginResult =
  | { ok: true; userId: string; twoFactor: boolean }
  | { ok: false; reason: "invalid" | "locked" | "rate_limited" | "inactive" };

/** True when this network has had too many failed sign-in steps (password or code) in the last 15 minutes. */
export async function ipRateLimited(ip: string | null): Promise<boolean> {
  if (!ip) return false;
  const since = new Date(Date.now() - WINDOW_MS);
  const [{ n }] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.loginAttempts)
    .where(and(eq(schema.loginAttempts.ip, ip), eq(schema.loginAttempts.success, false), gt(schema.loginAttempts.createdAt, since)));
  return n >= MAX_FAILED_PER_IP;
}

export async function recordLoginAttempt(email: string, ip: string | null, success: boolean) {
  await db().insert(schema.loginAttempts).values({ email: email.trim().toLowerCase(), ip, success });
}

/**
 * Verifies credentials with account lockout and per-IP throttling. Errors never reveal whether an email exists.
 * For a user with two-factor sign-in on, a correct password only opens the code step: the failed-attempt count is
 * kept until the code is right, so entering the password again does not reset the lockout.
 */
export async function attemptLogin(emailRaw: string, password: string, ip: string | null): Promise<LoginResult> {
  const email = emailRaw.trim().toLowerCase();
  if (await ipRateLimited(ip)) return { ok: false, reason: "rate_limited" };
  const [user] = await db().select().from(schema.users).where(sql`lower(${schema.users.email}) = ${email}`).limit(1);
  const record = (success: boolean) => recordLoginAttempt(email, ip, success);

  if (!user) {
    // Spend comparable time so response timing does not reveal unknown emails.
    await verifyPassword(password, "scrypt$32768$8$1$AAAAAAAAAAAAAAAAAAAAAA==$" + "A".repeat(86) + "==");
    await record(false);
    return { ok: false, reason: "invalid" };
  }
  if (user.lockedUntil && user.lockedUntil > new Date()) {
    await record(false);
    return { ok: false, reason: "locked" };
  }
  const valid = await verifyPassword(password, user.passwordHash);
  if (!valid) {
    const failed = user.failedLoginCount + 1;
    await db()
      .update(schema.users)
      .set({ failedLoginCount: failed, lockedUntil: failed >= MAX_FAILED_PER_ACCOUNT ? new Date(Date.now() + LOCK_MS) : null })
      .where(eq(schema.users.id, user.id));
    await record(false);
    return { ok: false, reason: failed >= MAX_FAILED_PER_ACCOUNT ? "locked" : "invalid" };
  }
  if (!user.isActive) {
    await record(false);
    return { ok: false, reason: "inactive" };
  }
  if (user.totpEnabledAt) return { ok: true, userId: user.id, twoFactor: true };
  await db().update(schema.users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(schema.users.id, user.id));
  await record(true);
  return { ok: true, userId: user.id, twoFactor: false };
}
