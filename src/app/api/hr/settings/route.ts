import { audit } from "@/lib/audit";
import { route } from "@/lib/api";
import { getSettings, saveSettings } from "@/lib/settings";

/** Payroll settings are owned by payroll approvers (Director, Super Administrator), not general settings admins. */
export const PUT = route({ permission: "payroll.approve" }, async ({ req, user, client }) => {
  const body = (await req.json()) as Record<string, unknown>;
  const before = await getSettings("hr");
  const next: Record<string, unknown> = { ...before };
  for (const [k, v] of Object.entries(body)) {
    if (!(k in before)) continue;
    const prev = (before as Record<string, unknown>)[k];
    if (Array.isArray(prev)) next[k] = (Array.isArray(v) ? v : []).map(Number).filter((x) => Number.isInteger(x));
    else next[k] = typeof prev === "number" && typeof v === "string" ? Number(v) : v === null && typeof prev === "string" ? "" : v === null && typeof prev === "number" ? 0 : v;
  }
  const saved = await saveSettings("hr", next, user.id);
  await audit({ userId: user.id, action: "settings.hr.update", entityType: "settings", entityId: "hr", before, after: saved, ...client });
  return { ok: true, message: "Saved." };
});
