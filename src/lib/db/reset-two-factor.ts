/**
 * Break-glass: clears two-factor sign-in for one user when no administrator can sign in to reset it
 * (for example the only Super Administrator lost both their phone and their recovery codes).
 *   USER_EMAIL=someone@example.com npm run db:reset-two-factor
 * Run it on the server with database access. The user is signed out everywhere and, if their role requires it,
 * sets two-factor up again at their next sign-in. The reset is written to the audit trail.
 */
import { eq, sql } from "drizzle-orm";
import { closeDb, db, schema } from "./index";

async function main() {
  const email = process.env.USER_EMAIL?.trim().toLowerCase();
  if (!email) throw new Error("Set USER_EMAIL");
  const [u] = await db().select({ id: schema.users.id, enabledAt: schema.users.totpEnabledAt }).from(schema.users).where(sql`lower(${schema.users.email}) = ${email}`);
  if (!u) throw new Error(`No user with email ${email}`);
  if (!u.enabledAt) {
    console.log(`[reset-two-factor] ${email} does not have two-factor sign-in on — nothing changed.`);
    return;
  }
  await db().transaction(async (tx) => {
    await tx
      .update(schema.users)
      .set({ totpSecret: null, totpEnabledAt: null, totpLastStep: null, totpPendingSecret: null, totpPendingAt: null, updatedAt: new Date() })
      .where(eq(schema.users.id, u.id));
    await tx.delete(schema.userRecoveryCodes).where(eq(schema.userRecoveryCodes.userId, u.id));
    await tx.delete(schema.loginChallenges).where(eq(schema.loginChallenges.userId, u.id));
    await tx.delete(schema.sessions).where(eq(schema.sessions.userId, u.id));
    await tx.insert(schema.auditLogs).values({ action: "user.two_factor_reset", entityType: "user", entityId: u.id, summary: `Two-factor sign-in reset for ${email} from the command line` });
  });
  console.log(`[reset-two-factor] Two-factor sign-in cleared for ${email}. They have been signed out everywhere.`);
}

main()
  .then(closeDb)
  .catch(async (err) => {
    console.error("[reset-two-factor] failed:", err.message);
    await closeDb();
    process.exit(1);
  });
