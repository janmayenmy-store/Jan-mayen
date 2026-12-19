import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { runMigrations } from "@/lib/db/migrate";
import { seedReferenceData } from "@/lib/db/seed";
import { clearAccountCache } from "@/lib/services/ledger";

let migrated = false;

/** Migrates (once per run), empties every ERP table and re-seeds reference data. */
export async function resetDatabase() {
  if (!migrated) {
    await runMigrations();
    migrated = true;
  }
  const res = await db().execute<{ tablename: string }>(sql`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`);
  const tables = res.rows.map((r) => `"${r.tablename}"`).filter((t) => t !== '"__drizzle_migrations"');
  // audit_logs is append-only by trigger; TRUNCATE bypasses row triggers, which is what a test reset needs.
  if (tables.length) await db().execute(sql.raw(`TRUNCATE ${tables.join(", ")} RESTART IDENTITY CASCADE`));
  clearAccountCache();
  await db().transaction((tx) => seedReferenceData(tx));
}
