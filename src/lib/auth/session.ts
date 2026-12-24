import "server-only";
import { clientIpFrom } from "./client-ip";
import { and, eq, gt, ne } from "drizzle-orm";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { db, schema } from "@/lib/db";
import type { Role } from "@/lib/db/schema";
import { env, isProduction } from "@/lib/env";
import { randomToken, sha256 } from "@/lib/crypto";
import { getSettings } from "@/lib/settings";
import { can, permissionsFor, type Permission } from "./rbac";

export const SESSION_COOKIE = "jm_session";
/** Holds the code-step token between a correct password and the authenticator code. */
export const CHALLENGE_COOKIE = "jm_2fa";
const IDLE_TIMEOUT_MS = 2 * 60 * 60 * 1000; // sign out after 2 hours without activity
const TOUCH_INTERVAL_MS = 5 * 60 * 1000;

export type SessionUser = {
  id: string;
  email: string;
  name: string;
  role: Role;
  mustChangePassword: boolean;
  /** True when the user's role must use two-factor sign-in and they have not set it up yet. */
  mustEnrolTwoFactor: boolean;
  twoFactorEnabled: boolean;
  sessionId: string;
  permissions: Permission[];
};

export async function clientInfo() {
  const h = await headers();
  return {
    ip: clientIpFrom(h.get("x-forwarded-for"), h.get("x-real-ip"), env().TRUSTED_PROXY_HOPS),
    userAgent: h.get("user-agent")?.slice(0, 400) ?? null,
  };
}

export async function createSession(userId: string) {
  const token = randomToken(32);
  const id = sha256(token);
  const expiresAt = new Date(Date.now() + env().SESSION_TTL_HOURS * 3600_000);
  const { ip, userAgent } = await clientInfo();
  await db().insert(schema.sessions).values({ id, userId, expiresAt, ip, userAgent });
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    secure: isProduction(),
    sameSite: "lax",
    path: "/",
    expires: expiresAt,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await db().delete(schema.sessions).where(eq(schema.sessions.id, sha256(token)));
  jar.delete(SESSION_COOKIE);
}

export async function destroyAllSessionsFor(userId: string) {
  await db().delete(schema.sessions).where(eq(schema.sessions.userId, userId));
}

/** Signs the user out on every other device, keeping the session making this request. */
export async function destroyOtherSessions(userId: string, keepSessionId: string) {
  await db().delete(schema.sessions).where(and(eq(schema.sessions.userId, userId), ne(schema.sessions.id, keepSessionId)));
}

export async function setChallengeCookie(token: string, expires: Date) {
  const jar = await cookies();
  jar.set(CHALLENGE_COOKIE, token, { httpOnly: true, secure: isProduction(), sameSite: "strict", path: "/api/auth", expires });
}

export async function readChallengeCookie() {
  return (await cookies()).get(CHALLENGE_COOKIE)?.value;
}

export async function clearChallengeCookie() {
  (await cookies()).set(CHALLENGE_COOKIE, "", { httpOnly: true, secure: isProduction(), sameSite: "strict", path: "/api/auth", maxAge: 0 });
}

/** Returns the signed-in user, or null. Expired or idle sessions are removed. */
export async function getSessionUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const id = sha256(token);
  const now = new Date();
  const rows = await db()
    .select({
      sessionId: schema.sessions.id,
      lastSeenAt: schema.sessions.lastSeenAt,
      userId: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      role: schema.users.role,
      isActive: schema.users.isActive,
      mustChangePassword: schema.users.mustChangePassword,
      totpEnabledAt: schema.users.totpEnabledAt,
    })
    .from(schema.sessions)
    .innerJoin(schema.users, eq(schema.users.id, schema.sessions.userId))
    .where(and(eq(schema.sessions.id, id), gt(schema.sessions.expiresAt, now)))
    .limit(1);
  const row = rows[0];
  if (!row || !row.isActive) return null;
  if (now.getTime() - row.lastSeenAt.getTime() > IDLE_TIMEOUT_MS) {
    await db().delete(schema.sessions).where(eq(schema.sessions.id, id));
    return null;
  }
  if (now.getTime() - row.lastSeenAt.getTime() > TOUCH_INTERVAL_MS) {
    await db().update(schema.sessions).set({ lastSeenAt: now }).where(eq(schema.sessions.id, id));
  }
  const twoFactorEnabled = !!row.totpEnabledAt;
  const mustEnrolTwoFactor = !twoFactorEnabled && (await getSettings("security")).twoFactorRequiredRoles.includes(row.role);
  return {
    id: row.userId,
    email: row.email,
    name: row.name,
    role: row.role,
    mustChangePassword: row.mustChangePassword,
    mustEnrolTwoFactor,
    twoFactorEnabled,
    sessionId: row.sessionId,
    permissions: [...permissionsFor(row.role)],
  };
}

/** For server components: redirects to /login when signed out, renders 403 page when lacking permission. */
export async function requireUser(permission?: Permission): Promise<SessionUser> {
  const user = await getSessionUser();
  if (!user) redirect("/login");
  if (user.mustChangePassword) redirect("/account/password?required=1");
  if (user.mustEnrolTwoFactor) redirect("/account/two-factor?required=1");
  if (permission && !can(user.role, permission)) redirect(`/forbidden?need=${encodeURIComponent(permission)}`);
  return user;
}

export { purgeExpiredSessions } from "./session-maintenance";
