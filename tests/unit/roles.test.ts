/**
 * Phase 2 controls, roles: Accountant prepares, Finance Manager approves and locks, the Auditor reads and
 * exports but changes nothing. The Auditor check calls every mutating API route handler in the app.
 */
import { NextRequest } from "next/server";
import { describe, expect, it, vi } from "vitest";
import { PERMISSIONS, ROLES, can, permissionsFor } from "@/lib/auth/rbac";

vi.mock("server-only", () => ({}));
const sessionUser = vi.hoisted(() => ({ current: null as null | Record<string, unknown> }));
vi.mock("@/lib/auth/session", () => ({
  getSessionUser: async () => sessionUser.current,
  clientInfo: async () => ({ ip: null, userAgent: null }),
  requireUser: async () => sessionUser.current,
  createSession: async () => undefined,
  destroySession: async () => undefined,
  destroyAllSessionsFor: async () => undefined,
  destroyOtherSessions: async () => undefined,
  setChallengeCookie: async () => undefined,
  readChallengeCookie: async () => undefined,
  clearChallengeCookie: async () => undefined,
  SESSION_COOKIE: "jm_session",
  CHALLENGE_COOKIE: "jm_2fa",
}));

const MUTATING = ["POST", "PUT", "PATCH", "DELETE"] as const;
/** Handlers outside route(): sign-in (both steps), sign-out, the caller's own password, health and the signed Shopify webhook. */
const OUTSIDE_ROUTE_HELPER = ["auth/login", "auth/two-factor", "auth/logout", "account/password", "health", "webhooks/shopify"];
/** POSTs that change no business record. Adding to this list should be a deliberate decision. */
const AUDITOR_SAFE = ["POST account/two-factor", "POST assistant", "DELETE assistant/conversations/[id]", "POST notifications", "POST reports/generate"];

const ID = "00000000-0000-4000-8000-000000000001";
const params = { id: ID, itemId: ID, key: "accounting", provider: "shopify" };

describe("role permissions", () => {
  it("offers the Accountant, Finance Manager and Auditor roles and no Finance role", () => {
    expect(ROLES.map((r) => r.id)).toEqual(["super_admin", "director", "finance_manager", "accountant", "auditor", "inventory_manager", "marketing_manager", "operations"]);
  });

  it("splits approval and period locks from preparing", () => {
    expect(can("accountant", "accounting.manage")).toBe(true);
    expect(can("accountant", "accounting.approve")).toBe(false);
    expect(can("accountant", "accounting.lock")).toBe(false);
    expect(can("accountant", "purchasing.approve")).toBe(false);
    expect(can("accountant", "payroll.approve")).toBe(false);
    for (const p of ["accounting.manage", "accounting.approve", "accounting.lock", "purchasing.approve", "payroll.approve"] as const) expect(can("finance_manager", p)).toBe(true);
    expect(can("finance_manager", "users.manage")).toBe(false);
    expect(can("director", "accounting.approve")).toBe(true);
  });

  it("lets only the Director and Super Admin reopen a closed year", () => {
    expect(can("super_admin", "accounting.reopen_year")).toBe(true);
    expect(can("director", "accounting.reopen_year")).toBe(true);
    for (const r of ["finance_manager", "accountant", "auditor", "inventory_manager", "marketing_manager", "operations"] as const) expect(can(r, "accounting.reopen_year")).toBe(false);
  });

  it("gives the Auditor reading, reporting and the audit log, and nothing that changes data or shows personal data", () => {
    const granted = [...permissionsFor("auditor")];
    expect(granted).toEqual(expect.arrayContaining(["accounting.view", "reports.financial", "reports.generate", "audit.view", "payroll.view"]));
    const changing = granted.filter((p) => /\.(manage|approve|lock|run|pii|export|warehouses)$/.test(p) || p === "self.service" || p === "users.manage");
    expect(changing).toEqual([]);
    expect(PERMISSIONS.length).toBeGreaterThan(granted.length);
  });
});

describe("the Auditor changes nothing", () => {
  const modules = import.meta.glob("../../src/app/api/**/route.ts");
  const routes = Object.keys(modules).map((file) => ({ file, path: file.replace(/^.*src\/app\/api\//, "").replace(/\/route\.ts$/, "") }));

  it("finds the API routes", () => {
    expect(routes.length).toBeGreaterThan(80);
  });

  it("refuses every mutating API route except the few that change no record", async () => {
    sessionUser.current = { id: ID, email: "auditor@example.com", name: "Auditor", role: "auditor", mustChangePassword: false, sessionId: "s", permissions: [...permissionsFor("auditor")] };
    const refused: string[] = [];
    const allowed: string[] = [];
    const wrongReason: string[] = [];
    for (const r of routes) {
      if (OUTSIDE_ROUTE_HELPER.includes(r.path)) continue;
      const mod = (await modules[r.file]()) as Record<string, unknown>;
      for (const method of MUTATING) {
        const handler = mod[method] as undefined | ((req: NextRequest, ctx: { params: Promise<Record<string, string>> }) => Promise<Response>);
        if (!handler) continue;
        const name = `${method} ${r.path}`;
        if (AUDITOR_SAFE.includes(name)) {
          allowed.push(name);
          continue;
        }
        const res = await handler(new NextRequest(`https://erp.example.test/api/${r.path}`, { method, body: "{}", headers: { "content-type": "application/json" } }), { params: Promise.resolve(params) });
        if (res.status !== 403) {
          wrongReason.push(`${name} → ${res.status}`);
          continue;
        }
        refused.push(name);
        // Where the Auditor holds the route's permission, the read-only rule itself must be what refuses.
        const body = (await res.json()) as { error: string };
        if (body.error !== "You do not have permission for this action" && !/Auditor role can read and export/.test(body.error)) wrongReason.push(`${name} → ${body.error}`);
      }
    }
    expect(wrongReason).toEqual([]);
    expect(allowed.sort()).toEqual([...AUDITOR_SAFE].sort());
    expect(refused.length).toBeGreaterThan(100);
    // Routes the Auditor has the permission for are refused by the read-only rule, not by luck.
    expect(refused).toEqual(expect.arrayContaining(["PUT settings/[key]", "POST hr/claims/[id]", "POST hr/leave/[id]"]));
  });
});
