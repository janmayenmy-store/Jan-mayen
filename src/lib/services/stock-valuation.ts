/**
 * Stock valuation as at the end of a date.
 *
 * Quantities come from the stock movement history (every change to stock is a movement), so the units held in
 * each warehouse at the end of any past day are exact. Each variant is valued at the unit cost in force at that
 * moment, from the cost history (variant_cost_history): the ERP weighted-average cost, or Shopify's unit cost
 * where the ERP has none — the same basis the ledger uses when it costs a sale.
 *
 * Nothing is estimated: units with no cost recorded at the date, and negative quantities, are listed without a
 * value. The ledger's 1200 Inventory balance at the date is shown beside the total; it is the figure in the
 * balance sheet, and the difference is explained, not adjusted.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { formatDate, periodBounds } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";

export type ValuationLine = {
  variantId: string;
  product: string;
  variant: string;
  sku: string | null;
  color: string | null;
  size: string | null;
  warehouse: string;
  quantity: number;
  unitCost: number | null;
  costBasis: "erp_avg_cost" | "shopify_unit_cost" | "missing";
  value: number | null;
};

export async function stockValuationAt(asOf: string, opts: { warehouseId?: string } = {}) {
  const { to } = periodBounds({ start: asOf, end: asOf });
  const r = await db().execute(sql`
    WITH q AS (
      SELECT m.variant_id, m.warehouse_id, SUM(m.quantity)::int AS qty
      FROM stock_movements m
      WHERE m.movement_date < ${to} ${opts.warehouseId ? sql`AND m.warehouse_id = ${opts.warehouseId}` : sql``}
      GROUP BY m.variant_id, m.warehouse_id
      HAVING SUM(m.quantity) <> 0
    )
    SELECT q.variant_id, q.qty, w.name AS warehouse, p.title AS product, v.title AS variant, v.sku, v.color, v.size,
           h.avg_cost, h.shopify_unit_cost
    FROM q JOIN variants v ON v.id = q.variant_id JOIN products p ON p.id = v.product_id JOIN warehouses w ON w.id = q.warehouse_id
    LEFT JOIN LATERAL (
      SELECT ch.avg_cost, ch.shopify_unit_cost FROM variant_cost_history ch
      WHERE ch.variant_id = q.variant_id AND ch.effective_at < ${to}
      ORDER BY ch.effective_at DESC, ch.id DESC LIMIT 1
    ) h ON true
    ORDER BY p.title, v.title, w.name`);
  const lines: ValuationLine[] = (r.rows as Record<string, string | number | null>[]).map((x) => {
    const avg = x.avg_cost == null ? null : Number(x.avg_cost);
    const shop = x.shopify_unit_cost == null ? null : Number(x.shopify_unit_cost);
    const unitCost = avg ?? shop;
    const quantity = Number(x.qty);
    return {
      variantId: String(x.variant_id),
      product: String(x.product),
      variant: String(x.variant),
      sku: (x.sku as string | null) ?? null,
      color: (x.color as string | null) ?? null,
      size: (x.size as string | null) ?? null,
      warehouse: String(x.warehouse),
      quantity,
      unitCost,
      costBasis: avg != null ? "erp_avg_cost" : shop != null ? "shopify_unit_cost" : "missing",
      value: unitCost == null || quantity < 0 ? null : Math.round(unitCost * quantity * 100) / 100,
    };
  });
  const ledger = opts.warehouseId
    ? null
    : Number(
        (
          (
            await db().execute(sql`
              SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS b FROM journal_lines jl
              JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
              WHERE a.code = ${ACC.inventory} AND je.status = 'posted' AND je.entry_date <= ${asOf}`)
          ).rows[0] as { b: string }
        ).b,
      );
  const valued = lines.filter((l) => l.value !== null);
  const total = Math.round(valued.reduce((t, l) => t + (l.value ?? 0) * 100, 0)) / 100;
  const byWarehouse = new Map<string, { units: number; value: number }>();
  for (const l of lines) {
    const w = byWarehouse.get(l.warehouse) ?? { units: 0, value: 0 };
    w.units += l.quantity;
    w.value = Math.round((w.value + (l.value ?? 0)) * 100) / 100;
    byWarehouse.set(l.warehouse, w);
  }
  return {
    asOf,
    lines,
    units: lines.reduce((t, l) => t + l.quantity, 0),
    total,
    unvalued: lines.filter((l) => l.value === null && l.quantity > 0),
    negative: lines.filter((l) => l.quantity < 0),
    byWarehouse: [...byWarehouse.entries()].map(([warehouse, v]) => ({ warehouse, ...v })),
    ledgerBalance: ledger,
    difference: ledger === null ? null : Math.round((total - ledger) * 100) / 100,
  };
}

export type StockValuation = Awaited<ReturnType<typeof stockValuationAt>>;

const BASIS = { erp_avg_cost: "ERP average cost", shopify_unit_cost: "Shopify unit cost", missing: "No cost at the date" } as const;

export async function stockValuationDoc(asOf: string, opts: { warehouseId?: string } = {}): Promise<ReportDoc> {
  const v = await stockValuationAt(asOf, opts);
  const notes = [
    "Units from the stock movement history at the end of the day; each valued at the unit cost in force then (ERP weighted-average cost, else Shopify's unit cost).",
  ];
  if (v.unvalued.length) notes.push(`${v.unvalued.length} line(s), ${v.unvalued.reduce((t, l) => t + l.quantity, 0)} unit(s), have no cost recorded at the date and are not valued.`);
  if (v.negative.length) notes.push(`${v.negative.length} line(s) show negative stock at the date and are not valued; check the movements for those items.`);
  if (v.difference) {
    notes.push(
      `The valuation differs from the ledger's ${ACC.inventory} Inventory balance by RM ${v.difference.toFixed(2)}. Common causes: stock not yet costed (opening stock not posted), unposted Shopify stock differences, and unvalued lines above. The balance sheet uses the ledger figure.`,
    );
  }
  return {
    title: "Stock valuation",
    meta: [
      { label: "As at", value: formatDate(asOf) },
      ...(opts.warehouseId ? [{ label: "Warehouse", value: v.byWarehouse[0]?.warehouse ?? "—" }] : []),
    ],
    kpis: [
      { label: "Units", value: v.units, format: "integer" },
      { label: "Stock value", value: v.total, format: "money" },
      ...(v.ledgerBalance === null ? [] : [{ label: `Ledger ${ACC.inventory} Inventory`, value: v.ledgerBalance, format: "money" as const }]),
    ],
    sheets: [
      {
        name: "Valuation",
        columns: [
          { key: "product", label: "Product", width: 32 },
          { key: "color", label: "Colour", width: 14 },
          { key: "size", label: "Size", width: 10 },
          { key: "sku", label: "SKU", width: 16 },
          { key: "warehouse", label: "Warehouse", width: 20 },
          { key: "quantity", label: "Units", format: "integer" },
          { key: "unitCost", label: "Unit cost", format: "money" },
          { key: "value", label: "Value", format: "money" },
          { key: "basis", label: "Cost basis", width: 18 },
        ],
        rows: [
          ...v.lines.map((l) => ({ product: l.product, color: l.color ?? "", size: l.size ?? "", sku: l.sku ?? "", warehouse: l.warehouse, quantity: l.quantity, unitCost: l.unitCost, value: l.value, basis: l.quantity < 0 ? "Negative stock" : BASIS[l.costBasis] })),
          { product: "Total", kind: "total", quantity: v.units, value: v.total },
        ],
        pdfRows: 1000,
      },
      {
        name: "By warehouse",
        columns: [
          { key: "warehouse", label: "Warehouse", width: 28 },
          { key: "units", label: "Units", format: "integer" },
          { key: "value", label: "Value", format: "money" },
        ],
        rows: v.byWarehouse,
      },
    ],
    notes,
  };
}
