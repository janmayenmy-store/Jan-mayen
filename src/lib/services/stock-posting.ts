/**
 * Ledger postings for stock changes made in Shopify (audit finding C1).
 *
 * When Shopify reports an on-hand quantity that the ERP's own documents do not explain (a count correction,
 * damage, loss or stock found in Shopify admin), the sync records a "shopify_sync" stock movement at the
 * variant's weighted-average cost. This module books the value of those movements, netted per business day:
 *
 *   Net decrease   Dr 5010 Inventory shrinkage & write-offs   Cr 1200 Inventory
 *   Net increase   Dr 1200 Inventory                          Cr 5010 Inventory shrinkage & write-offs
 *
 * One entry per day (source "shopify_stock", id = the date). Later changes on the same day post as
 * adjustments through syncPosting, so a webhook arriving twice or out of order never double-counts.
 * Units without a known cost carry no value and are listed in the inventory reconciliation instead.
 */
import { sql } from "drizzle-orm";
import { db, type DbOrTx, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { BUSINESS_TZ } from "@/lib/dates";
import { toSen } from "@/lib/money";
import { postedNet, syncPosting } from "./ledger";

export const SHOPIFY_STOCK_SOURCE = "shopify_stock";

/** Value (MYR, signed: negative = stock lost) of Shopify-side changes recorded on a business day. */
export async function shopifyStockValueForDay(tx: DbOrTx, day: string) {
  const res = await tx.execute<{ value: string | null; units: number; uncosted: number }>(sql`
    SELECT ROUND(COALESCE(SUM(quantity * unit_cost) FILTER (WHERE unit_cost IS NOT NULL), 0), 2) AS value,
           COALESCE(SUM(quantity), 0)::int AS units,
           COALESCE(SUM(ABS(quantity)) FILTER (WHERE unit_cost IS NULL), 0)::int AS uncosted
    FROM stock_movements
    WHERE movement_type = 'shopify_sync' AND (movement_date AT TIME ZONE ${BUSINESS_TZ})::date = ${day}::date
  `);
  const r = res.rows[0];
  return { valueSen: toSen(Number(r.value ?? 0)), units: Number(r.units), uncostedUnits: Number(r.uncosted) };
}

/** Brings the ledger entry for one day's Shopify stock changes in line with the movements recorded. */
export async function postShopifyStockDay(tx: Tx, day: string, userId?: string | null) {
  const { valueSen, units } = await shopifyStockValueForDay(tx, day);
  const lines =
    valueSen < 0
      ? [
          { account: ACC.shrinkage, debit: -valueSen },
          { account: ACC.inventory, credit: -valueSen },
        ]
      : valueSen > 0
        ? [
            { account: ACC.inventory, debit: valueSen },
            { account: ACC.shrinkage, credit: valueSen },
          ]
        : [];
  return syncPosting(tx, {
    sourceType: SHOPIFY_STOCK_SOURCE,
    sourceId: day,
    eventBase: "diff",
    date: day,
    adjustmentDate: day,
    description: `Stock changes made in Shopify on ${day} (${units >= 0 ? "+" : ""}${units} units at average cost)`,
    lines,
    userId,
  });
}

/** Days whose Shopify stock movements are not (fully) reflected in the ledger, oldest first. */
export async function unpostedShopifyStockDays(tx: DbOrTx = db()) {
  const res = await tx.execute<{ day: string; value: string; posted: string }>(sql`
    WITH mv AS (
      SELECT (movement_date AT TIME ZONE ${BUSINESS_TZ})::date::text AS day,
             ROUND(COALESCE(SUM(quantity * unit_cost) FILTER (WHERE unit_cost IS NOT NULL), 0), 2) AS value
      FROM stock_movements WHERE movement_type = 'shopify_sync' GROUP BY 1
    ),
    gl AS (
      SELECT e.source_id AS day, SUM(l.debit - l.credit) AS posted
      FROM journal_lines l
      JOIN journal_entries e ON e.id = l.journal_entry_id
      JOIN accounts a ON a.id = l.account_id
      WHERE e.source_type = ${SHOPIFY_STOCK_SOURCE} AND e.status = 'posted' AND a.code = ${ACC.inventory}
      GROUP BY 1
    )
    SELECT COALESCE(mv.day, gl.day) AS day, COALESCE(mv.value, 0) AS value, COALESCE(gl.posted, 0) AS posted
    FROM mv FULL JOIN gl ON gl.day = mv.day
    WHERE COALESCE(mv.value, 0) <> COALESCE(gl.posted, 0)
    ORDER BY 1
  `);
  return res.rows.map((r) => ({ day: r.day, valueSen: toSen(Number(r.value)), postedSen: toSen(Number(r.posted)) }));
}

/** Catch-up: posts every day that is out of step (used by "Post unposted Shopify activity" and maintenance). */
export async function postShopifyStockDifferences(userId?: string | null) {
  const days = await unpostedShopifyStockDays();
  let posted = 0;
  for (const d of days) {
    const res = await db().transaction((tx) => postShopifyStockDay(tx, d.day, userId));
    if (res !== "unchanged") posted++;
  }
  return { days: days.length, posted };
}

/** Net already posted for a day (sen, Inventory side), for tests and the reconciliation screen. */
export async function postedShopifyStockDay(tx: DbOrTx, day: string) {
  const { net } = await postedNet(tx, SHOPIFY_STOCK_SOURCE, day, "diff");
  return net.get(ACC.inventory) ?? 0;
}
