import { audit } from "@/lib/audit";
import { badRequest, HttpError, route } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { getSettings, saveSettings, SETTINGS_SCHEMAS, type SettingsKey } from "@/lib/settings";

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
    throw new HttpError(403, "Only Finance or the Super Administrator can change the period lock date");
  }
  if (!can(user.role, "settings.manage") && !(key === "accounting" && can(user.role, "accounting.lock"))) {
    throw new HttpError(403, "You do not have permission to change settings");
  }
  const saved = await saveSettings(key, { ...before, ...body }, user.id);
  await audit({ userId: user.id, action: `settings.${key}.update`, entityType: "settings", entityId: key, before, after: saved, ...client });
  return saved;
});
