/**
 * Inventory analytics: valuation, low stock, movers, dead stock, ageing and turnover.
 *
 * - Unit cost for valuation = ERP weighted-average landed cost, else the unit cost recorded in Shopify.
 *   Variants with neither are reported as "units without cost" and excluded from the value.
 * - Damaged units are part of on-hand stock but are shown separately and excluded from "available".
 * - Ageing uses FIFO receipt layers (opening stock, goods receipts, restocked returns).
 */
import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";
import { addDays, localDate, periodBounds, periodLength, type Period } from "@/lib/dates";
import { getSettings } from "@/lib/settings";
import { accountBalances } from "@/lib/services/ledger";

async function rows<T>(q: SQL): Promise<T[]> {
  return (await db().execute(q)).rows as T[];
}
const n = (v: unknown) => Number(v ?? 0);

const UNIT_COST = sql`COALESCE(v.avg_cost, v.shopify_unit_cost)`;

export async function inventoryValuation() {
  const byWarehouse = await rows<Record<string, string>>(sql`
    SELECT w.id, w.code, w.name, (w.type = 'shopify_location') AS is_shopify_location,
           COALESCE(SUM(s.on_hand), 0)::int AS on_hand, COALESCE(SUM(s.available), 0)::int AS available,
           COALESCE(SUM(s.damaged), 0)::int AS damaged, COALESCE(SUM(s.reserved), 0)::int AS reserved,
           COALESCE(SUM(s.on_hand * ${UNIT_COST}), 0) AS value,
           COALESCE(SUM(s.on_hand * v.price), 0) AS retail_value,
           COALESCE(SUM(s.on_hand) FILTER (WHERE ${UNIT_COST} IS NULL), 0)::int AS units_without_cost
    FROM warehouses w
    LEFT JOIN stock_levels s ON s.warehouse_id = w.id
    LEFT JOIN variants v ON v.id = s.variant_id AND v.deleted_at IS NULL
    WHERE w.is_active
    GROUP BY w.id ORDER BY w.name
  `);
  const ws = byWarehouse.map((w) => ({
    id: w.id,
    code: w.code,
    name: w.name,
    isShopifyLocation: Boolean(w.is_shopify_location),
    onHand: n(w.on_hand),
    available: n(w.available),
    damaged: n(w.damaged),
    reserved: n(w.reserved),
    value: Math.round(n(w.value) * 100) / 100,
    retailValue: Math.round(n(w.retail_value) * 100) / 100,
    unitsWithoutCost: n(w.units_without_cost),
  }));
  const sum = (k: keyof (typeof ws)[number]) => ws.reduce((a, w) => a + (w[k] as number), 0);
  return {
    warehouses: ws,
    onHand: sum("onHand"),
    available: sum("available"),
    damaged: sum("damaged"),
    value: Math.round(sum("value") * 100) / 100,
    retailValue: Math.round(sum("retailValue") * 100) / 100,
    unitsWithoutCost: sum("unitsWithoutCost"),
  };
}

export type StockRow = {
  variantId: string;
  productId: string;
  product: string;
  variant: string;
  sku: string | null;
  color: string | null;
  size: string | null;
  onHand: number;
  available: number;
  reorderPoint: number;
  reorderQty: number;
};

/** Variants (tracked, active) whose available stock is at or below their reorder point. */
export async function lowStock(limit = 100): Promise<StockRow[]> {
  const s = await getSettings("inventory");
  const data = await rows<Record<string, string>>(sql`
    SELECT v.id AS variant_id, p.id AS product_id, p.title AS product, v.title AS variant, v.sku, v.color, v.size,
           COALESCE(SUM(sl.on_hand), 0)::int AS on_hand, COALESCE(SUM(sl.available), 0)::int AS available,
           COALESCE(v.reorder_point, ${s.defaultReorderPoint})::int AS reorder_point,
           COALESCE(v.reorder_qty, ${s.defaultReorderQty})::int AS reorder_qty
    FROM variants v JOIN products p ON p.id = v.product_id
    LEFT JOIN stock_levels sl ON sl.variant_id = v.id
    WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND v.tracked AND v.status = 'active' AND p.status = 'ACTIVE'
    GROUP BY v.id, p.id
    HAVING COALESCE(SUM(sl.available), 0) <= COALESCE(v.reorder_point, ${s.defaultReorderPoint})
    ORDER BY COALESCE(SUM(sl.available), 0) ASC, p.title
    LIMIT ${limit}
  `);
  return data.map((d) => ({
    variantId: d.variant_id,
    productId: d.product_id,
    product: d.product,
    variant: d.variant,
    sku: d.sku,
    color: d.color,
    size: d.size,
    onHand: n(d.on_hand),
    available: n(d.available),
    reorderPoint: n(d.reorder_point),
    reorderQty: n(d.reorder_qty),
  }));
}

export type MoverRow = StockRow & {
  unitsSold: number;
  sellThrough: number | null;
  dailyRate: number;
  daysOfCover: number | null;
  lastSoldAt: string | null;
  value: number | null;
  classification: "fast" | "steady" | "slow" | "dead" | "no stock";
};

/**
 * Per-variant movement for a period: units sold, sell-through (sold ÷ (sold + on hand)), days of cover,
 * and a classification. Dead stock = on hand with no sale in the last N days (Settings → Inventory).
 */
export async function stockMovers(p: Period, opts: { limit?: number; classification?: MoverRow["classification"] } = {}): Promise<MoverRow[]> {
  const s = await getSettings("inventory");
  const { from, to } = periodBounds(p);
  const deadSince = new Date(Date.now() - s.deadStockDays * 86_400_000);
  const days = periodLength(p);
  const data = await rows<Record<string, string>>(sql`
    WITH sold AS (
      SELECT l.variant_id, SUM(l.quantity)::int AS units
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded AND o.cancelled_at IS NULL AND l.variant_id IS NOT NULL
      GROUP BY l.variant_id
    ),
    last_sale AS (
      SELECT l.variant_id, MAX(o.processed_at) AS at
      FROM order_lines l JOIN orders o ON o.id = l.order_id
      WHERE NOT o.is_excluded AND o.cancelled_at IS NULL AND l.variant_id IS NOT NULL
      GROUP BY l.variant_id
    ),
    stock AS (
      SELECT variant_id, SUM(on_hand)::int AS on_hand, SUM(available)::int AS available FROM stock_levels GROUP BY variant_id
    )
    SELECT v.id AS variant_id, p.id AS product_id, p.title AS product, v.title AS variant, v.sku, v.color, v.size,
           COALESCE(st.on_hand, 0) AS on_hand, COALESCE(st.available, 0) AS available,
           COALESCE(v.reorder_point, ${s.defaultReorderPoint}) AS reorder_point, COALESCE(v.reorder_qty, ${s.defaultReorderQty}) AS reorder_qty,
           COALESCE(sold.units, 0) AS units_sold, ls.at AS last_sold_at,
           COALESCE(v.created_at_source, v.created_at) AS created_at,
           COALESCE(st.on_hand, 0) * ${UNIT_COST} AS value
    FROM variants v JOIN products p ON p.id = v.product_id
    LEFT JOIN sold ON sold.variant_id = v.id
    LEFT JOIN last_sale ls ON ls.variant_id = v.id
    LEFT JOIN stock st ON st.variant_id = v.id
    WHERE v.deleted_at IS NULL AND p.deleted_at IS NULL AND v.tracked
  `);
  const out = data.map((d): MoverRow => {
    const sold = n(d.units_sold);
    const onHand = n(d.on_hand);
    const rate = sold / days;
    const lastSold = d.last_sold_at ? new Date(d.last_sold_at) : null;
    const createdAt = d.created_at ? new Date(d.created_at) : null;
    const st = sold + onHand > 0 ? sold / (sold + onHand) : null;
    let classification: MoverRow["classification"];
    if (onHand <= 0) classification = "no stock";
    else if ((!lastSold || lastSold < deadSince) && (!createdAt || createdAt < deadSince)) classification = "dead";
    else if (st !== null && st >= 0.5) classification = "fast";
    else if (st !== null && st < s.slowMovingSellThrough) classification = "slow";
    else classification = "steady";
    return {
      variantId: d.variant_id,
      productId: d.product_id,
      product: d.product,
      variant: d.variant,
      sku: d.sku,
      color: d.color,
      size: d.size,
      onHand,
      available: n(d.available),
      reorderPoint: n(d.reorder_point),
      reorderQty: n(d.reorder_qty),
      unitsSold: sold,
      sellThrough: st,
      dailyRate: rate,
      daysOfCover: rate > 0 ? Math.max(0, Math.round(onHand / rate)) : null,
      lastSoldAt: lastSold ? localDate(lastSold) : null,
      value: d.value === null ? null : Math.round(n(d.value) * 100) / 100,
      classification,
    };
  });
  const filtered = opts.classification ? out.filter((r) => r.classification === opts.classification) : out;
  filtered.sort((a, b) => b.unitsSold - a.unitsSold || b.onHand - a.onHand);
  return opts.limit ? filtered.slice(0, opts.limit) : filtered;
}

/** Remaining FIFO layers bucketed by age (days since receipt). */
export async function stockAgeing() {
  const s = await getSettings("inventory");
  const buckets = [...s.agingBucketsDays].sort((a, b) => a - b);
  const data = await rows<Record<string, string>>(sql`
    SELECT GREATEST(0, EXTRACT(DAY FROM now() - received_at))::int AS age, SUM(quantity_remaining)::int AS units, SUM(quantity_remaining * unit_cost) AS value
    FROM cost_layers WHERE quantity_remaining > 0
    GROUP BY 1
  `);
  const labels = buckets.map((b, i) => (i === 0 ? `0–${b} days` : `${buckets[i - 1] + 1}–${b} days`)).concat(`Over ${buckets[buckets.length - 1]} days`);
  const result = labels.map((label) => ({ label, units: 0, value: 0 }));
  for (const d of data) {
    const age = n(d.age);
    let idx = buckets.findIndex((b) => age <= b);
    if (idx === -1) idx = buckets.length;
    result[idx].units += n(d.units);
    result[idx].value = Math.round((result[idx].value + n(d.value)) * 100) / 100;
  }
  return result;
}

/**
 * Inventory turnover for a period = cost of sales ÷ average inventory value, using the ledger
 * inventory account (1200) at the start and end of the period. Null when the ledger has no inventory.
 */
export async function inventoryTurnover(p: Period) {
  const [open] = await accountBalances(db(), { to: addDays(p.start, -1), codes: ["1200"] });
  const [close] = await accountBalances(db(), { to: p.end, codes: ["1200"] });
  const cogs = await accountBalances(db(), { from: p.start, to: p.end, codes: ["5000"] });
  const avg = ((open?.netSen ?? 0) + (close?.netSen ?? 0)) / 2;
  const cogsSen = cogs[0]?.netSen ?? 0;
  const turnover = avg > 0 ? cogsSen / avg : null;
  const days = periodLength(p);
  return {
    openingValue: (open?.netSen ?? 0) / 100,
    closingValue: (close?.netSen ?? 0) / 100,
    cogs: cogsSen / 100,
    turnover,
    daysInventoryOutstanding: turnover ? Math.round(days / turnover) : null,
  };
}
