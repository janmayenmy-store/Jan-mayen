import { sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";

/** Deletes expired sessions (run daily by the worker). Kept free of Next.js imports so the worker can use it. */
export async function purgeExpiredSessions() {
  await db().delete(schema.sessions).where(sql`${schema.sessions.expiresAt} < now()`);
  // Sign-in code steps that were never finished.
  await db().delete(schema.loginChallenges).where(sql`${schema.loginChallenges.expiresAt} < now()`);
}
