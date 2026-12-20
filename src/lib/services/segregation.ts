/**
 * Segregation of duties: the person who raised or prepared a record does not approve it.
 *
 * "Prepared" means created the record or changed what it says. The audit log is the record of who did that,
 * because it is append-only; mechanical refreshes (recalculating payroll from current data) do not count.
 * The database enforces the creator rule on its own as well (migration 0014).
 */
import { and, eq, inArray } from "drizzle-orm";
import { schema, type DbOrTx } from "@/lib/db";

/** Users whose audit-log entries show they created or changed this record. */
export async function preparedBy(tx: DbOrTx, entityType: string, entityId: string, actions: string[], alsoIds: (string | null | undefined)[] = []): Promise<Set<string>> {
  const rows = await tx
    .select({ userId: schema.auditLogs.userId })
    .from(schema.auditLogs)
    .where(and(eq(schema.auditLogs.entityType, entityType), eq(schema.auditLogs.entityId, entityId), inArray(schema.auditLogs.action, actions)));
  return new Set([...rows.map((r) => r.userId), ...alsoIds].filter((x): x is string => !!x));
}

/** Audit actions that count as preparing each kind of record. */
export const PREPARING_ACTIONS = {
  purchase_order: ["purchasing.po.create", "purchasing.po.update"],
  payroll_run: ["payroll.run.create", "payroll.line.add", "payroll.line.remove", "payroll.item.update"],
  statutory_rule_set: ["payroll.rules.create", "payroll.rules.update", "payroll.rules.import_table"],
} as const;
