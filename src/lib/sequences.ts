import { sql } from "drizzle-orm";
import type { DbOrTx } from "@/lib/db";

/**
 * Next gapless document number for a prefix, e.g. nextNumber(tx, "PO") → "PO-2026-00001".
 * Uses a row lock on the sequence so concurrent requests never get the same number.
 */
export async function nextNumber(tx: DbOrTx, prefix: string, opts: { yearly?: boolean; pad?: number } = {}): Promise<string> {
  const year = new Date().getFullYear();
  const key = opts.yearly === false ? prefix : `${prefix}-${year}`;
  const res = await tx.execute<{ value: number }>(sql`
    INSERT INTO document_sequences (prefix, next_value) VALUES (${key}, 2)
    ON CONFLICT (prefix) DO UPDATE SET next_value = document_sequences.next_value + 1
    RETURNING next_value - 1 AS value`);
  const value = Number(res.rows[0].value);
  return `${key}-${String(value).padStart(opts.pad ?? 5, "0")}`;
}
