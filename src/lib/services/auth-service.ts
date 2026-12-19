import { and, eq, gt, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { verifyPassword } from "@/lib/auth/password";

const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILED_PER_ACCOUNT = 5;
const MAX_FAILED_PER_IP = 25;
const LOCK_MS = 15 * 60 * 1000;

export type LoginResult = { ok: true; userId: string } | { ok: false; reason: "invalid" | "locked" | "rate_limited" | "inactive" };

/** Verifies credentials with account lockout and per-IP throttling. Errors never reveal whether an email exists. */
export async function attemptLogin(emailRaw: string, password: string, ip: string | null): Promise<LoginResult> {
  const email = emailRaw.trim().toLowerCase();
  const since = new Date(Date.now() - WINDOW_MS);
  if (ip) {
    const [{ n }] = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(schema.loginAttempts)
      .where(and(eq(schema.loginAttempts.ip, ip), eq(schema.loginAttempts.success, false), gt(schema.loginAttempts.createdAt, since)));
    if (n >= MAX_FAILED_PER_IP) return { ok: false, reason: "rate_limited" };
  }
  const [user] = await db().select().from(schema.users).where(sql`lower(${schema.users.email}) = ${email}`).limit(1);
  const record = async (success: boolean) => db().insert(schema.loginAttempts).values({ email, ip, success });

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
  await db().update(schema.users).set({ failedLoginCount: 0, lockedUntil: null, lastLoginAt: new Date() }).where(eq(schema.users.id, user.id));
  await record(true);
  return { ok: true, userId: user.id };
}
