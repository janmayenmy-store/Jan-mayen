/**
 * Phase 2 roles in the database: migration 0012 turns every Finance user into an Accountant, the database
 * refuses unknown roles, and a Finance Manager can move the period lock date but nothing else in the group.
 */
import { readFileSync } from "node:fs";
import path from "node:path";
import { eq, sql } from "drizzle-orm";
import { NextRequest } from "next/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { permissionsFor } from "@/lib/auth/rbac";
import type { Role } from "@/lib/db/schema";
import { getSettings, saveSettings } from "@/lib/settings";
import { resetDatabase } from "../helpers/db";

vi.mock("server-only", () => ({}));
const sessionUser = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => sessionUser.current,
  clientInfo: async () => ({ ip: null, userAgent: null }),
}));

const { PUT } = await import("@/app/api/settings/[key]/route");

async function makeUser(role: Role, email: string) {
  const [u] = await db().insert(schema.users).values({ email, name: role, role, passwordHash: "x" }).returning();
  return u;
}
function signInAs(u: { id: string; email: string; role: string }) {
  sessionUser.current = { id: u.id, email: u.email, name: u.role, role: u.role, mustChangePassword: false, sessionId: "s", permissions: [...permissionsFor(u.role as Role)] };
}
/** The database's own message: drizzle wraps it in a "Failed query" error. */
const pgError = (p: Promise<unknown>) => p.then(() => "no error", (e: { cause?: { message?: string }; message: string }) => e.cause?.message ?? e.message);
const putAccounting = (body: unknown) =>
  PUT(new NextRequest("https://erp.example.test/api/settings/accounting", { method: "PUT", body: JSON.stringify(body), headers: { "content-type": "application/json" } }), { params: Promise.resolve({ key: "accounting" }) });

beforeAll(async () => {
  await resetDatabase();
});
afterAll(async () => {
  await closeDb();
});

describe("migration 0012", () => {
  it("turns Finance users into Accountants, then refuses roles the ERP does not define", async () => {
    const statements = readFileSync(path.resolve(__dirname, "../../drizzle/0012_roles_and_auditor.sql"), "utf8").split("--> statement-breakpoint");
    // Replay the migration against a Finance user, inside a transaction that is rolled back.
    let role = "";
    await expect(
      db().transaction(async (tx) => {
        await tx.execute(sql`ALTER TABLE users DROP CONSTRAINT users_role_check`);
        await tx.execute(sql`INSERT INTO users (email, name, role, password_hash) VALUES ('legacy-finance@example.com', 'Legacy', 'finance', 'x')`);
        for (const s of statements) await tx.execute(sql.raw(s));
        role = (await tx.execute<{ role: string }>(sql`SELECT role FROM users WHERE email = 'legacy-finance@example.com'`)).rows[0].role;
        tx.rollback();
      }),
    ).rejects.toThrow(/Rollback/);
    expect(role).toBe("accountant");
  });

  it("refuses the retired Finance role and any other unknown role", async () => {
    expect(await pgError(db().execute(sql`INSERT INTO users (email, name, role, password_hash) VALUES ('old@example.com', 'Old', 'finance', 'x')`))).toMatch(/users_role_check/);
    expect(await pgError(db().execute(sql`INSERT INTO users (email, name, role, password_hash) VALUES ('typo@example.com', 'Typo', 'super-admin', 'x')`))).toMatch(/users_role_check/);
    const u = await makeUser("auditor", "auditor@example.com");
    expect(u.role).toBe("auditor");
  });
});

describe("period lock date", () => {
  it("lets a Finance Manager move the lock date but nothing else in the accounting group", async () => {
    await saveSettings("accounting", { ...(await getSettings("accounting")), lockDate: "2026-10-31", sstRegistered: false }, null);
    signInAs(await makeUser("finance_manager", "fm@example.com"));
    const res = await putAccounting({ lockDate: "2026-11-30", sstRegistered: true, autoPostShopify: false });
    expect(res.status).toBe(200);
    const after = await getSettings("accounting");
    expect(after.lockDate).toBe("2026-11-30");
    expect(after.sstRegistered).toBe(false);
    expect(after.autoPostShopify).toBe(true);
    const [log] = await db().select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "settings.accounting.update"));
    expect(log.userId).toBe(sessionUser.current?.id);
  });

  it("refuses the lock date to an Accountant and to the Auditor", async () => {
    signInAs(await makeUser("accountant", "acc@example.com"));
    const res = await putAccounting({ lockDate: "2026-12-31" });
    expect(res.status).toBe(403);
    expect(((await res.json()) as { error: string }).error).toMatch(/Finance Manager, a Director or the Super Administrator/);

    signInAs((await db().select().from(schema.users).where(eq(schema.users.email, "auditor@example.com")))[0]);
    const res2 = await putAccounting({ lockDate: "2026-12-31" });
    expect(res2.status).toBe(403);
    expect(((await res2.json()) as { error: string }).error).toMatch(/Auditor role can read and export/);
    expect((await getSettings("accounting")).lockDate).toBe("2026-11-30");
  });
});
