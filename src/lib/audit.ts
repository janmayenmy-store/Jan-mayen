import { db, schema, type DbOrTx } from "@/lib/db";

export type AuditInput = {
  userId?: string | null;
  action: string; // e.g. "inventory.adjustment.post"
  entityType?: string;
  entityId?: string | null;
  summary?: string;
  before?: unknown;
  after?: unknown;
  ip?: string | null;
  userAgent?: string | null;
};

const SECRET_KEYS = /pass(word)?|secret|token|api[_-]?key|credential/i;

/** Removes anything that looks like a secret before it is written to the audit trail. */
export function redact(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, SECRET_KEYS.test(k) ? "[redacted]" : redact(v)]),
    );
  }
  return value;
}

export async function audit(input: AuditInput, tx?: DbOrTx) {
  await (tx ?? db()).insert(schema.auditLogs).values({
    userId: input.userId ?? null,
    action: input.action,
    entityType: input.entityType,
    entityId: input.entityId ?? null,
    summary: input.summary,
    before: input.before === undefined ? null : (redact(input.before) as object),
    after: input.after === undefined ? null : (redact(input.after) as object),
    ip: input.ip ?? null,
    userAgent: input.userAgent ?? null,
  });
}
