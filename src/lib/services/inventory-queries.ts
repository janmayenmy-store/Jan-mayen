/**
 * Read models for the inventory screens: stock by variant (size and colour kept as separate attributes),
 * movements, and the adjustment / transfer / stocktake documents.
 */
import { and, asc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { likeTerm } from "@/lib/page";
import { getSettings } from "@/lib/settings";
import { variantLabel } from "./purchasing-queries";

const n = (v: unknown) => Number(v ?? 0);

export type StockView = "all" | "instock" | "low" | "out" | "damaged";
export type StockFilter = { q?: string; color?: string; size?: string; warehouseId?: string; view?: StockView; page?: number; pageSize?: number };

function stockWhere(f: StockFilter, reorderDefault: number): SQL {
  const conds: SQL[] = [sql`v.deleted_at IS NULL`, sql`p.deleted_at IS NULL`, sql`v.tracked`];
  if (f.q) {
    const t = likeTerm(f.q);
    conds.push(sql`(p.title ILIKE ${t} OR v.title ILIKE ${t} OR v.sku ILIKE ${t} OR v.barcode ILIKE ${t})`);
  }
  if (f.color) conds.push(f.color === "—" ? sql`v.color IS NULL` : sql`v.color = ${f.color}`);
  if (f.size) conds.push(f.size === "—" ? sql`v.size IS NULL` : sql`v.size = ${f.size}`);
  if (f.view === "instock") conds.push(sql`COALESCE(lv.on_hand, 0) > 0`);
  if (f.view === "out") conds.push(sql`COALESCE(lv.available, 0) <= 0`);
  if (f.view === "damaged") conds.push(sql`COALESCE(lv.damaged, 0) > 0`);
  if (f.view === "low") conds.push(sql`v.status = 'active' AND p.status = 'ACTIVE' AND COALESCE(lv.available, 0) <= COALESCE(v.reorder_point, ${reorderDefault})`);
  return sql.join(conds, sql` AND `);
}

const levels = (warehouseId?: string) => sql`
  SELECT variant_id, SUM(on_hand)::int AS on_hand, SUM(available)::int AS available, SUM(committed)::int AS committed,
         SUM(reserved)::int AS reserved, SUM(damaged)::int AS damaged, SUM(incoming)::int AS incoming,
         jsonb_object_agg(warehouse_id, on_hand) AS by_warehouse
  FROM stock_levels ${warehouseId ? sql`WHERE warehouse_id = ${warehouseId}` : sql``}
  GROUP BY variant_id`;

export async function stockList(f: StockFilter) {
  const inv = await getSettings("inventory");
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const data = (
    await db().execute(sql`
      WITH lv AS (${levels(f.warehouseId)})
      SELECT v.id, p.id AS product_id, p.title AS product, v.title AS variant, v.sku, v.color, v.size, v.price,
             COALESCE(v.avg_cost, v.shopify_unit_cost) AS unit_cost, (v.avg_cost IS NOT NULL) AS erp_cost,
             COALESCE(v.reorder_point, ${inv.defaultReorderPoint})::int AS reorder_point,
             COALESCE(lv.on_hand, 0) AS on_hand, COALESCE(lv.available, 0) AS available, COALESCE(lv.committed, 0) AS committed,
             COALESCE(lv.reserved, 0) AS reserved, COALESCE(lv.damaged, 0) AS damaged, COALESCE(lv.incoming, 0) AS incoming,
             lv.by_warehouse, COUNT(*) OVER() AS total
      FROM variants v JOIN products p ON p.id = v.product_id
      LEFT JOIN lv ON lv.variant_id = v.id
      WHERE ${stockWhere(f, inv.defaultReorderPoint)}
      ORDER BY ${f.view === "low" || f.view === "out" ? sql`COALESCE(lv.available, 0) ASC, ` : sql``}p.title, v.position
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`)
  ).rows as Record<string, unknown>[];
  return {
    total: data.length ? n(data[0].total) : 0,
    page,
    pageSize,
    rows: data.map((r) => ({
      id: String(r.id),
      productId: String(r.product_id),
      product: String(r.product),
      variant: String(r.variant),
      sku: (r.sku as string | null) ?? null,
      color: (r.color as string | null) ?? null,
      size: (r.size as string | null) ?? null,
      price: n(r.price),
      unitCost: r.unit_cost == null ? null : n(r.unit_cost),
      erpCost: Boolean(r.erp_cost),
      reorderPoint: n(r.reorder_point),
      onHand: n(r.on_hand),
      available: n(r.available),
      committed: n(r.committed),
      reserved: n(r.reserved),
      damaged: n(r.damaged),
      incoming: n(r.incoming),
      byWarehouse: (r.by_warehouse as Record<string, number> | null) ?? {},
    })),
  };
}

/** On-hand and available units grouped by one attribute (colour or size), with the same filters as the list. */
export async function stockByAttribute(attr: "color" | "size", f: StockFilter) {
  const inv = await getSettings("inventory");
  const col = attr === "color" ? sql`v.color` : sql`v.size`;
  const data = (
    await db().execute(sql`
      WITH lv AS (${levels(f.warehouseId)})
      SELECT COALESCE(${col}, '—') AS label, COUNT(*)::int AS variants, SUM(COALESCE(lv.on_hand, 0))::int AS on_hand, SUM(COALESCE(lv.available, 0))::int AS available
      FROM variants v JOIN products p ON p.id = v.product_id LEFT JOIN lv ON lv.variant_id = v.id
      WHERE ${stockWhere(f, inv.defaultReorderPoint)}
      GROUP BY 1 ORDER BY on_hand DESC, label LIMIT 40`)
  ).rows as Record<string, unknown>[];
  return data.map((r) => ({ label: String(r.label), variants: n(r.variants), onHand: n(r.on_hand), available: n(r.available) }));
}

/** Distinct colours and sizes in use, for the filters. */
export async function stockFacets() {
  const data = (
    await db().execute(sql`
      SELECT 'color' AS k, COALESCE(color, '—') AS v, COUNT(*)::int AS c FROM variants WHERE deleted_at IS NULL AND tracked GROUP BY 2
      UNION ALL
      SELECT 'size', COALESCE(size, '—'), COUNT(*)::int FROM variants WHERE deleted_at IS NULL AND tracked GROUP BY 2`)
  ).rows as { k: string; v: string; c: number }[];
  const SIZE_ORDER = ["XXS", "XS", "S", "M", "L", "XL", "XXL", "2XL", "3XL", "4XL", "5XL", "FREE", "FREE SIZE", "OS", "ONE SIZE"];
  const sizeRank = (s: string) => {
    const i = SIZE_ORDER.indexOf(s.toUpperCase());
    if (i >= 0) return i;
    const num = Number.parseFloat(s);
    return Number.isFinite(num) ? 100 + num : 1000;
  };
  return {
    colors: data.filter((d) => d.k === "color").map((d) => d.v).sort((a, b) => a.localeCompare(b)),
    sizes: data.filter((d) => d.k === "size").map((d) => d.v).sort((a, b) => sizeRank(a) - sizeRank(b) || a.localeCompare(b)),
  };
}

/* ───────────── Warehouses ───────────── */

export async function listWarehouses(includeInactive = true) {
  const data = (
    await db().execute(sql`
      SELECT w.*, COALESCE(SUM(s.on_hand), 0)::int AS on_hand, COALESCE(SUM(s.available), 0)::int AS available, COALESCE(SUM(s.damaged), 0)::int AS damaged,
             COALESCE(SUM(s.on_hand * COALESCE(v.avg_cost, v.shopify_unit_cost)), 0) AS value,
             COUNT(s.variant_id) FILTER (WHERE s.on_hand > 0)::int AS skus
      FROM warehouses w LEFT JOIN stock_levels s ON s.warehouse_id = w.id LEFT JOIN variants v ON v.id = s.variant_id AND v.deleted_at IS NULL
      ${includeInactive ? sql`` : sql`WHERE w.is_active`}
      GROUP BY w.id ORDER BY w.is_active DESC, w.is_default DESC, w.name`)
  ).rows as Record<string, unknown>[];
  return data.map((w) => ({
    id: String(w.id),
    code: String(w.code),
    name: String(w.name),
    type: w.type as "erp" | "shopify_location",
    shopifyLocationId: (w.shopify_location_id as string | null) ?? null,
    address: (w.address as string | null) ?? null,
    isActive: Boolean(w.is_active),
    isDefault: Boolean(w.is_default),
    onHand: n(w.on_hand),
    available: n(w.available),
    damaged: n(w.damaged),
    value: Math.round(n(w.value) * 100) / 100,
    skus: n(w.skus),
  }));
}

/* ───────────── Movements ───────────── */

export type MovementFilter = { productId?: string; variantId?: string; warehouseId?: string; type?: string; from?: string; to?: string; q?: string; page?: number; pageSize?: number };

export async function listMovements(f: MovementFilter) {
  const pageSize = f.pageSize ?? 50;
  const page = Math.max(1, f.page ?? 1);
  const conds: SQL[] = [sql`true`];
  if (f.productId) conds.push(sql`v.product_id = ${f.productId}`);
  if (f.variantId) conds.push(sql`m.variant_id = ${f.variantId}`);
  if (f.warehouseId) conds.push(sql`m.warehouse_id = ${f.warehouseId}`);
  if (f.type) conds.push(sql`m.movement_type = ${f.type}`);
  if (f.from) conds.push(sql`m.movement_date >= (${f.from}::date)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur'`);
  if (f.to) conds.push(sql`m.movement_date < ((${f.to}::date + 1)::timestamp AT TIME ZONE 'Asia/Kuala_Lumpur')`);
  if (f.q) {
    const t = likeTerm(f.q);
    conds.push(sql`(p.title ILIKE ${t} OR v.title ILIKE ${t} OR v.sku ILIKE ${t} OR m.reference_no ILIKE ${t} OR m.movement_no ILIKE ${t})`);
  }
  const data = (
    await db().execute(sql`
      SELECT m.id, m.movement_no, m.movement_date, m.movement_type, m.quantity, m.damaged_delta, m.unit_cost, m.on_hand_after,
             m.reference_type, m.reference_id, m.reference_no, m.note, m.source, m.shopify_push_status,
             v.id AS variant_id, p.id AS product_id, p.title AS product, v.title AS variant, v.sku, v.color, v.size,
             w.name AS warehouse, u.name AS user_name, COUNT(*) OVER() AS total
      FROM stock_movements m
      JOIN variants v ON v.id = m.variant_id JOIN products p ON p.id = v.product_id
      JOIN warehouses w ON w.id = m.warehouse_id LEFT JOIN users u ON u.id = m.created_by
      WHERE ${sql.join(conds, sql` AND `)}
      ORDER BY m.movement_date DESC, m.id DESC
      LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`)
  ).rows as Record<string, unknown>[];
  return {
    total: data.length ? n(data[0].total) : 0,
    page,
    pageSize,
    rows: data.map((r) => ({
      id: n(r.id),
      movementNo: String(r.movement_no),
      date: r.movement_date as Date,
      type: String(r.movement_type),
      quantity: n(r.quantity),
      damagedDelta: n(r.damaged_delta),
      unitCost: r.unit_cost == null ? null : n(r.unit_cost),
      onHandAfter: r.on_hand_after == null ? null : n(r.on_hand_after),
      referenceType: (r.reference_type as string | null) ?? null,
      referenceId: (r.reference_id as string | null) ?? null,
      referenceNo: (r.reference_no as string | null) ?? null,
      note: (r.note as string | null) ?? null,
      source: String(r.source),
      pushStatus: String(r.shopify_push_status),
      variantId: String(r.variant_id),
      productId: String(r.product_id),
      product: String(r.product),
      variant: String(r.variant),
      sku: (r.sku as string | null) ?? null,
      warehouse: String(r.warehouse),
      user: (r.user_name as string | null) ?? null,
    })),
  };
}

/** Link to the document behind a movement, when the ERP has a page for it. */
export function movementHref(type: string | null, id: string | null): string | null {
  if (!type || !id) return null;
  switch (type) {
    case "adjustment":
      return `/inventory/adjustments/${id}`;
    case "transfer":
      return `/inventory/transfers/${id}`;
    case "stocktake":
      return `/inventory/stocktakes/${id}`;
    case "grn":
      return `/purchasing/receipts/${id}`;
    case "order":
      return `/orders/${id}`;
    default:
      return null;
  }
}

/* ───────────── Documents ───────────── */

const docLines = (table: "stock_adjustment_lines" | "stock_transfer_lines" | "stocktake_lines", fk: string) => sql.raw(`(SELECT COUNT(*) FROM ${table} x WHERE x.${fk} = d.id)::int`);

export async function listAdjustments(f: { status?: string } = {}) {
  return (
    await db().execute(sql`
      SELECT d.id, d.adjustment_no, d.reason, d.status, d.note, d.created_at, d.posted_at, w.name AS warehouse, u.name AS created_by,
             ${docLines("stock_adjustment_lines", "adjustment_id")} AS lines,
             (SELECT COALESCE(SUM(quantity), 0) FROM stock_adjustment_lines x WHERE x.adjustment_id = d.id)::int AS units
      FROM stock_adjustments d JOIN warehouses w ON w.id = d.warehouse_id LEFT JOIN users u ON u.id = d.created_by
      WHERE ${f.status ? sql`d.status = ${f.status}` : sql`true`}
      ORDER BY d.created_at DESC LIMIT 300`)
  ).rows as { id: string; adjustment_no: string; reason: string; status: string; note: string | null; created_at: Date; posted_at: Date | null; warehouse: string; created_by: string | null; lines: number; units: number }[];
}

async function userNames(ids: (string | null)[]) {
  const list = ids.filter((x): x is string => !!x);
  if (!list.length) return new Map<string, string>();
  const rows = await db().select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function onHandAt(warehouseId: string, variantIds: string[]) {
  if (!variantIds.length) return new Map<string, { onHand: number; available: number }>();
  const rows = await db()
    .select({ variantId: schema.stockLevels.variantId, onHand: schema.stockLevels.onHand, available: schema.stockLevels.available })
    .from(schema.stockLevels)
    .where(and(eq(schema.stockLevels.warehouseId, warehouseId), inArray(schema.stockLevels.variantId, variantIds)));
  return new Map(rows.map((r) => [r.variantId, { onHand: r.onHand, available: r.available }]));
}

const variantCols = { label: variantLabel, sku: schema.variants.sku, productId: schema.products.id, unitCost: sql<string | null>`COALESCE(${schema.variants.avgCost}, ${schema.variants.shopifyUnitCost})` };

export async function adjustmentDetail(id: string) {
  const [row] = await db()
    .select({ adj: schema.stockAdjustments, warehouse: schema.warehouses })
    .from(schema.stockAdjustments)
    .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.stockAdjustments.warehouseId))
    .where(eq(schema.stockAdjustments.id, id))
    .limit(1);
  if (!row) return null;
  const lines = await db()
    .select({ id: schema.stockAdjustmentLines.id, variantId: schema.stockAdjustmentLines.variantId, quantity: schema.stockAdjustmentLines.quantity, note: schema.stockAdjustmentLines.note, ...variantCols })
    .from(schema.stockAdjustmentLines)
    .innerJoin(schema.variants, eq(schema.variants.id, schema.stockAdjustmentLines.variantId))
    .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
    .where(eq(schema.stockAdjustmentLines.adjustmentId, id))
    .orderBy(asc(schema.products.title), asc(schema.variants.position));
  const [names, stock] = await Promise.all([userNames([row.adj.createdBy, row.adj.postedBy]), onHandAt(row.adj.warehouseId, lines.map((l) => l.variantId))]);
  return { ...row, lines: lines.map((l) => ({ ...l, current: stock.get(l.variantId) ?? { onHand: 0, available: 0 } })), createdByName: names.get(row.adj.createdBy ?? "") ?? null, postedByName: names.get(row.adj.postedBy ?? "") ?? null };
}

export async function listTransfers(f: { status?: string } = {}) {
  return (
    await db().execute(sql`
      SELECT d.id, d.transfer_no, d.status, d.note, d.created_at, d.shipped_at, d.received_at, wf.name AS from_warehouse, wt.name AS to_warehouse,
             ${docLines("stock_transfer_lines", "transfer_id")} AS lines,
             (SELECT COALESCE(SUM(quantity), 0) FROM stock_transfer_lines x WHERE x.transfer_id = d.id)::int AS units,
             (SELECT SUM(received_quantity) FROM stock_transfer_lines x WHERE x.transfer_id = d.id)::int AS received
      FROM stock_transfers d JOIN warehouses wf ON wf.id = d.from_warehouse_id JOIN warehouses wt ON wt.id = d.to_warehouse_id
      WHERE ${f.status ? sql`d.status = ${f.status}` : sql`true`}
      ORDER BY d.created_at DESC LIMIT 300`)
  ).rows as { id: string; transfer_no: string; status: string; note: string | null; created_at: Date; shipped_at: Date | null; received_at: Date | null; from_warehouse: string; to_warehouse: string; lines: number; units: number; received: number | null }[];
}

export async function transferDetail(id: string) {
  const [t] = await db().select().from(schema.stockTransfers).where(eq(schema.stockTransfers.id, id)).limit(1);
  if (!t) return null;
  const whs = await db().select().from(schema.warehouses).where(inArray(schema.warehouses.id, [t.fromWarehouseId, t.toWarehouseId]));
  const lines = await db()
    .select({ id: schema.stockTransferLines.id, variantId: schema.stockTransferLines.variantId, quantity: schema.stockTransferLines.quantity, receivedQuantity: schema.stockTransferLines.receivedQuantity, ...variantCols })
    .from(schema.stockTransferLines)
    .innerJoin(schema.variants, eq(schema.variants.id, schema.stockTransferLines.variantId))
    .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
    .where(eq(schema.stockTransferLines.transferId, id))
    .orderBy(asc(schema.products.title), asc(schema.variants.position));
  const [names, fromStock] = await Promise.all([userNames([t.createdBy]), onHandAt(t.fromWarehouseId, lines.map((l) => l.variantId))]);
  return {
    t,
    from: whs.find((w) => w.id === t.fromWarehouseId)!,
    to: whs.find((w) => w.id === t.toWarehouseId)!,
    lines: lines.map((l) => ({ ...l, fromAvailable: fromStock.get(l.variantId)?.available ?? 0 })),
    createdByName: names.get(t.createdBy ?? "") ?? null,
  };
}

export async function listStocktakes(f: { status?: string } = {}) {
  return (
    await db().execute(sql`
      SELECT d.id, d.stocktake_no, d.status, d.note, d.created_at, d.posted_at, w.name AS warehouse,
             ${docLines("stocktake_lines", "stocktake_id")} AS lines,
             (SELECT COUNT(*) FROM stocktake_lines x WHERE x.stocktake_id = d.id AND x.counted_qty IS NOT NULL)::int AS counted,
             (SELECT COUNT(*) FROM stocktake_lines x WHERE x.stocktake_id = d.id AND x.counted_qty IS NOT NULL AND x.counted_qty <> x.system_qty)::int AS variances
      FROM stocktakes d JOIN warehouses w ON w.id = d.warehouse_id
      WHERE ${f.status ? sql`d.status = ${f.status}` : sql`true`}
      ORDER BY d.created_at DESC LIMIT 300`)
  ).rows as { id: string; stocktake_no: string; status: string; note: string | null; created_at: Date; posted_at: Date | null; warehouse: string; lines: number; counted: number; variances: number }[];
}

export async function stocktakeDetail(id: string) {
  const [row] = await db()
    .select({ st: schema.stocktakes, warehouse: schema.warehouses })
    .from(schema.stocktakes)
    .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.stocktakes.warehouseId))
    .where(eq(schema.stocktakes.id, id))
    .limit(1);
  if (!row) return null;
  const lines = await db()
    .select({
      id: schema.stocktakeLines.id,
      variantId: schema.stocktakeLines.variantId,
      systemQty: schema.stocktakeLines.systemQty,
      countedQty: schema.stocktakeLines.countedQty,
      product: schema.products.title,
      variant: schema.variants.title,
      color: schema.variants.color,
      size: schema.variants.size,
      barcode: schema.variants.barcode,
      ...variantCols,
    })
    .from(schema.stocktakeLines)
    .innerJoin(schema.variants, eq(schema.variants.id, schema.stocktakeLines.variantId))
    .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
    .where(eq(schema.stocktakeLines.stocktakeId, id))
    .orderBy(asc(schema.products.title), asc(schema.variants.position));
  const [names, stock] = await Promise.all([userNames([row.st.createdBy, row.st.postedBy]), onHandAt(row.st.warehouseId, lines.map((l) => l.variantId))]);
  return {
    ...row,
    lines: lines.map((l) => ({ ...l, currentQty: stock.get(l.variantId)?.onHand ?? 0 })),
    createdByName: names.get(row.st.createdBy ?? "") ?? null,
    postedByName: names.get(row.st.postedBy ?? "") ?? null,
  };
}
