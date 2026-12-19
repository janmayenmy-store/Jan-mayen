import { db, schema, type DbOrTx } from "@/lib/db";
import type { Permission } from "@/lib/auth/rbac";

export async function notify(
  n: {
    type: string;
    title: string;
    body?: string;
    severity?: "info" | "warning" | "critical";
    entityType?: string;
    entityId?: string;
    permission?: Permission;
    dedupeKey?: string;
  },
  tx?: DbOrTx,
) {
  await (tx ?? db())
    .insert(schema.notifications)
    .values({ ...n, severity: n.severity ?? "info" })
    .onConflictDoNothing({ target: schema.notifications.dedupeKey });
}
