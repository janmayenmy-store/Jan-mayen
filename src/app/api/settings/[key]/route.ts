import { audit } from "@/lib/audit";
import { badRequest, HttpError, route } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { getSettings, saveSettings, SETTINGS_SCHEMAS, type Settings, type SettingsKey } from "@/lib/settings";
import { assertAccountingSettingsChange } from "@/lib/services/year-end";

const isKey = (k: string): k is SettingsKey => k in SETTINGS_SCHEMAS;

export const GET = route({ permission: "settings.view" }, async ({ params }) => {
  if (!isKey(params.key)) throw badRequest("Unknown settings group");
  return getSettings(params.key);
});

export const PUT = route({ permission: "settings.view" }, async ({ params, req, user, client }) => {
  const key = params.key;
  if (!isKey(key)) throw badRequest("Unknown settings group");
  const body = await req.json();
  const before = await getSettings(key);
  // The period lock is a finance control: only roles with accounting.lock may move it.
  if (key === "accounting" && (body?.lockDate ?? "") !== (before as { lockDate?: string }).lockDate && !can(user.role, "accounting.lock")) {
    throw new HttpError(403, "Only a Finance Manager, a Director or the Super Administrator can change the period lock date");
  }
  if (!can(user.role, "settings.manage") && !(key === "accounting" && can(user.role, "accounting.lock"))) {
    throw new HttpError(403, "You do not have permission to change settings");
  }
  // Without settings.manage, a lock-holder may move the lock date and nothing else in the group.
  const changes = can(user.role, "settings.manage") ? (body ?? {}) : { lockDate: body?.lockDate ?? null };
  const next = { ...before, ...coerceLike(before as Record<string, unknown>, changes) };
  // Once a year is closed, the lock cannot move before its end and the financial year cannot change.
  if (key === "accounting") await assertAccountingSettingsChange(before as Settings<"accounting">, SETTINGS_SCHEMAS.accounting.parse(next));
  const saved = await saveSettings(key, next, user.id);
  await audit({ userId: user.id, action: `settings.${key}.update`, entityType: "settings", entityId: key, before, after: saved, ...client });
  return saved;
});

/** Form values arrive as strings or null; convert them to the type of the setting they replace. */
function coerceLike(before: Record<string, unknown>, body: Record<string, unknown>) {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(body)) {
    if (!(k in before)) continue;
    const prev = before[k];
    if (v === null || v === undefined) out[k] = typeof prev === "string" ? "" : Array.isArray(prev) ? [] : prev;
    else if (prev && typeof prev === "object" && !Array.isArray(prev) && typeof v === "object" && !Array.isArray(v)) out[k] = { ...prev, ...coerceLike(prev as Record<string, unknown>, v as Record<string, unknown>) };
    else if (typeof prev === "number" && typeof v === "string") out[k] = Number(v);
    else if (Array.isArray(prev) && Array.isArray(v) && typeof prev[0] === "number") out[k] = v.map(Number);
    else out[k] = v;
  }
  return out;
}
