import { z } from "zod";
import { asc, sql } from "drizzle-orm";
import { route, conflict } from "@/lib/api";
import { audit } from "@/lib/audit";
import { db, schema } from "@/lib/db";
import { hashPassword } from "@/lib/auth/password";
import { ROLES } from "@/lib/auth/rbac";
import { randomToken } from "@/lib/crypto";

const roleIds = ROLES.map((r) => r.id) as [string, ...string[]];

export const GET = route({ permission: "users.manage" }, async () => {
  const users = await db()
    .select({
      id: schema.users.id,
      email: schema.users.email,
      name: schema.users.name,
      role: schema.users.role,
      isActive: schema.users.isActive,
      lastLoginAt: schema.users.lastLoginAt,
      createdAt: schema.users.createdAt,
    })
    .from(schema.users)
    .orderBy(asc(schema.users.name));
  return { users };
});

/** Creates a user with a one-time temporary password that must be changed at first sign-in. */
export const POST = route(
  { permission: "users.manage", body: z.object({ email: z.string().trim().toLowerCase().email(), name: z.string().trim().min(1).max(120), role: z.enum(roleIds) }) },
  async ({ body, user, client }) => {
    const [exists] = await db().select({ id: schema.users.id }).from(schema.users).where(sql`lower(${schema.users.email}) = ${body.email}`);
    if (exists) throw conflict("A user with this email already exists");
    const temporaryPassword = `${randomToken(9)}-Jm1`;
    const [created] = await db()
      .insert(schema.users)
      .values({ email: body.email, name: body.name, role: body.role as never, passwordHash: await hashPassword(temporaryPassword), mustChangePassword: true })
      .returning({ id: schema.users.id });
    await audit({ userId: user.id, action: "user.create", entityType: "user", entityId: created.id, after: { email: body.email, name: body.name, role: body.role }, ...client });
    return { id: created.id, temporaryPassword, message: "User created. Give them the temporary password through a secure channel; they must change it when they first sign in." };
  },
);
