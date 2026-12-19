import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/rbac";
import type { Column } from "@/lib/export";
import { listWarehouses, stockList, type StockView } from "@/lib/services/inventory-queries";

const query = z.object({
  q: z.string().max(100).optional(),
  color: z.string().max(60).optional(),
  size: z.string().max(60).optional(),
  warehouse: z.string().uuid().optional(),
  view: z.enum(["all", "instock", "low", "out", "damaged"]).optional(),
  format: zFormat.default("csv"),
});

export const GET = route({ permission: "inventory.view", query }, async ({ query, user, client }) => {
  const valuation = can(user.role, "inventory.valuation");
  const [{ rows }, warehouses] = await Promise.all([
    stockList({ q: query.q, color: query.color, size: query.size, warehouseId: query.warehouse, view: query.view as StockView | undefined, page: 1, pageSize: 50_000 }),
    listWarehouses(false),
  ]);
  const shown = query.warehouse ? warehouses.filter((w) => w.id === query.warehouse) : warehouses;
  const columns: Column[] = [
    { key: "product", label: "Product", width: 32 },
    { key: "variant", label: "Variant", width: 18 },
    { key: "sku", label: "SKU", width: 16 },
    { key: "color", label: "Colour", width: 12 },
    { key: "size", label: "Size", width: 8 },
    ...shown.map((w) => ({ key: `wh_${w.id}`, label: `${w.name} on hand`, format: "integer" as const })),
    { key: "onHand", label: "On hand", format: "integer" },
    { key: "available", label: "Available", format: "integer" },
    { key: "committed", label: "Committed", format: "integer" },
    { key: "damaged", label: "Damaged", format: "integer" },
    { key: "incoming", label: "Incoming", format: "integer" },
    { key: "reorderPoint", label: "Reorder point", format: "integer" },
    ...(valuation ? [{ key: "unitCost", label: "Unit cost", format: "money" as const }, { key: "value", label: "Value at cost", format: "money" as const }] : []),
  ];
  const data = rows.map((r) => ({
    ...r,
    ...Object.fromEntries(shown.map((w) => [`wh_${w.id}`, r.byWarehouse[w.id] ?? 0])),
    value: r.unitCost == null ? null : Math.round(r.unitCost * r.onHand * 100) / 100,
  }));
  await audit({ userId: user.id, action: "inventory.export", entityType: "stock", summary: `${data.length} rows (${query.format})`, ...client });
  return tableResponse({ name: "Stock", columns, rows: data }, query.format, {
    title: "Stock by variant",
    fileBase: "stock",
    meta: [
      { label: "Filter", value: [query.view && query.view !== "all" ? query.view : null, query.q, query.color, query.size, query.warehouse ? shown[0]?.name : null].filter(Boolean).join(" · ") || "All tracked variants" },
      { label: "Source", value: "ERP stock levels (Shopify locations mirror Shopify)" },
    ],
    notes: valuation ? ["Unit cost is the ERP weighted-average landed cost, or Shopify's cost per item until the first goods receipt. Blank = no cost recorded; not included in value."] : [],
  });
});
