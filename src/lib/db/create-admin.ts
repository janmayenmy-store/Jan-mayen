/**
 * Creates the first Super Administrator.
 *   ADMIN_EMAIL=you@example.com ADMIN_NAME="Your Name" ADMIN_PASSWORD='...' npm run db:create-admin
 * The password must meet the policy (12+ characters, letters and a number/symbol).
 * The user is asked to change it at first sign-in unless ADMIN_KEEP_PASSWORD=1.
 */
import { sql } from "drizzle-orm";
import { closeDb, db, schema } from "./index";
import { hashPassword, validatePasswordStrength } from "../auth/password";

async function main() {
  const email = process.env.ADMIN_EMAIL?.trim().toLowerCase();
  const name = process.env.ADMIN_NAME?.trim() || "Administrator";
  const password = process.env.ADMIN_PASSWORD ?? "";
  if (!email) throw new Error("Set ADMIN_EMAIL");
  const weak = validatePasswordStrength(password);
  if (weak) throw new Error(weak);
  const existing = await db().select({ id: schema.users.id }).from(schema.users).where(sql`lower(${schema.users.email}) = ${email}`);
  if (existing.length) {
    console.log(`[create-admin] ${email} already exists — nothing changed.`);
    return;
  }
  await db().insert(schema.users).values({
    email,
    name,
    role: "super_admin",
    passwordHash: await hashPassword(password),
    mustChangePassword: process.env.ADMIN_KEEP_PASSWORD !== "1",
  });
  await db().insert(schema.auditLogs).values({ action: "user.create", entityType: "user", summary: `Bootstrap super administrator ${email} created from CLI` });
  console.log(`[create-admin] Super Administrator ${email} created.`);
}

main()
  .then(closeDb)
  .catch(async (err) => {
    console.error("[create-admin] failed:", err.message);
    await closeDb();
    process.exit(1);
  });
