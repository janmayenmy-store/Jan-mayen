import { desc, eq, inArray, isNull, or } from "drizzle-orm";
import { z } from "zod";
import { route } from "@/lib/api";
import { db, schema } from "@/lib/db";

function hrefFor(entityType: string | null, entityId: string | null) {
  if (!entityType || !entityId) return null;
  const map: Record<string, string> = {
    order: `/orders/${entityId}`,
    variant: `/products/variants/${entityId}`,
    product: `/products/${entityId}`,
    sync: `/settings/sync`,
    report: `/reports/${entityId}`,
    purchase_order: `/purchasing/orders/${entityId}`,
    approval_request: `/accounting/approvals/${entityId}`,
  };
  return map[entityType] ?? null;
}

export const GET = route({ permission: "dashboard.view" }, async ({ user }) => {
  const rows = await db()
    .select()
    .from(schema.notifications)
    .where(or(isNull(schema.notifications.permission), inArray(schema.notifications.permission, user.permissions)))
    .orderBy(desc(schema.notifications.createdAt))
    .limit(30);
  const reads = rows.length
    ? await db()
        .select({ id: schema.notificationReads.notificationId })
        .from(schema.notificationReads)
        .where(eq(schema.notificationReads.userId, user.id))
    : [];
  const readSet = new Set(reads.map((r) => r.id));
  const items = rows.map((n) => ({
    id: n.id,
    title: n.title,
    body: n.body,
    severity: n.severity,
    createdAt: n.createdAt.toISOString(),
    read: readSet.has(n.id),
    href: hrefFor(n.entityType, n.entityId),
  }));
  return { items, unread: items.filter((i) => !i.read).length };
});

export const POST = route({ permission: "dashboard.view", auditorSafe: true, body: z.object({ all: z.boolean().optional(), ids: z.array(z.number()).optional() }) }, async ({ user, body }) => {
  let ids = body.ids ?? [];
  if (body.all) {
    const rows = await db()
      .select({ id: schema.notifications.id })
      .from(schema.notifications)
      .where(or(isNull(schema.notifications.permission), inArray(schema.notifications.permission, user.permissions)))
      .orderBy(desc(schema.notifications.createdAt))
      .limit(200);
    ids = rows.map((r) => r.id);
  }
  if (ids.length) {
    await db()
      .insert(schema.notificationReads)
      .values(ids.map((id) => ({ notificationId: id, userId: user.id })))
      .onConflictDoNothing();
  }
  return { ok: true };
});
