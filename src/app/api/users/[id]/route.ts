import { z } from "zod";
import { and, eq, ne, sql } from "drizzle-orm";
import { route, notFound, badRequest, zUuid } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { destroyAllSessionsFor } from "@/lib/auth/session";
import { ROLES } from "@/lib/auth/rbac";
import { randomToken } from "@/lib/crypto";
import { adminResetTwoFactor } from "@/lib/services/two-factor";

const roleIds = ROLES.map((r) => r.id) as [string, ...string[]];

async function activeSuperAdmins(excluding: string) {
  const [r] = await db()
    .select({ n: sql<number>`count(*)::int` })
    .from(schema.users)
    .where(and(eq(schema.users.role, "super_admin"), eq(schema.users.isActive, true), ne(schema.users.id, excluding)));
  return r.n;
}

/** Change name, role or active state; reset the password ({ resetPassword: true }) or two-factor sign-in ({ resetTwoFactor: true }). */
export const PATCH = route(
  {
    permission: "users.manage",
    body: z.object({ name: z.string().trim().min(1).max(120).optional(), role: z.enum(roleIds).optional(), isActive: z.boolean().optional(), resetPassword: z.boolean().optional(), resetTwoFactor: z.boolean().optional() }),
  },
  async ({ params, body, user, client }) => {
    const id = zUuid.parse(params.id);
    if (body.resetTwoFactor) {
      await adminResetTwoFactor(id, user.id, client);
      return { ok: true, message: "Two-factor sign-in reset. The user has been signed out and sets it up again at their next sign-in." };
    }
    const [before] = await db().select().from(schema.users).where(eq(schema.users.id, id));
    if (!before) throw notFound("User");
    const demoting = (body.role && body.role !== "super_admin") || body.isActive === false;
    if (before.role === "super_admin" && demoting && (await activeSuperAdmins(id)) === 0) {
      throw badRequest("Keep at least one active Super Administrator");
    }
    if (id === user.id && body.isActive === false) throw badRequest("You cannot deactivate your own account");

    const patch: Partial<typeof schema.users.$inferInsert> = { updatedAt: new Date() };
    if (body.name) patch.name = body.name;
    if (body.role) patch.role = body.role as never;
    if (body.isActive !== undefined) patch.isActive = body.isActive;
    let temporaryPassword: string | undefined;
    if (body.resetPassword) {
      temporaryPassword = `${randomToken(9)}-Jm1`;
      patch.passwordHash = await hashPassword(temporaryPassword);
      patch.mustChangePassword = true;
      patch.failedLoginCount = 0;
      patch.lockedUntil = null;
    }
    await db().update(schema.users).set(patch).where(eq(schema.users.id, id));
    // Role, access or password changes take effect immediately: sign the user out everywhere.
    if (body.role || body.isActive === false || body.resetPassword) await destroyAllSessionsFor(id);
    await audit({
      userId: user.id,
      action: body.resetPassword ? "user.password_reset" : "user.update",
      entityType: "user",
      entityId: id,
      before: { name: before.name, role: before.role, isActive: before.isActive },
      after: { name: body.name, role: body.role, isActive: body.isActive },
      ...client,
    });
    return {
      ok: true,
      temporaryPassword,
      message: temporaryPassword ? "Password reset. Give the user the temporary password through a secure channel." : "User updated.",
    };
  },
);
