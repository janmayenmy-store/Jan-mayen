import { z } from "zod";
import { route, tableResponse, zDate, zFormat } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { listMovements } from "@/lib/services/inventory-queries";

const query = z.object({
  product: z.string().uuid().optional(),
  warehouse: z.string().uuid().optional(),
  type: z.string().max(30).optional(),
  q: z.string().max(100).optional(),
  from: zDate.optional(),
  to: zDate.optional(),
  format: zFormat.default("csv"),
});

export const GET = route({ permission: "inventory.view", query }, async ({ query, user }) => {
  const valuation = can(user.role, "inventory.valuation");
  const { rows } = await listMovements({ productId: query.product, warehouseId: query.warehouse, type: query.type, q: query.q, from: query.from, to: query.to, page: 1, pageSize: 50_000 });
  return tableResponse(
    {
      name: "Movements",
      columns: [
        { key: "date", label: "Date", format: "datetime" },
        { key: "movementNo", label: "Movement" },
        { key: "product", label: "Product", width: 30 },
        { key: "variant", label: "Variant" },
        { key: "sku", label: "SKU" },
        { key: "warehouse", label: "Warehouse" },
        { key: "type", label: "Type" },
        { key: "quantity", label: "Qty", format: "integer" },
        { key: "onHandAfter", label: "On hand after", format: "integer" },
        ...(valuation ? [{ key: "unitCost", label: "Unit cost", format: "money" as const }] : []),
        { key: "referenceNo", label: "Reference" },
        { key: "source", label: "Source" },
        { key: "user", label: "By" },
        { key: "note", label: "Note", width: 30 },
      ],
      rows,
    },
    query.format,
    {
      title: "Stock movements",
      fileBase: "stock-movements",
      meta: [{ label: "Period", value: query.from || query.to ? `${query.from ?? "start"} to ${query.to ?? "today"}` : "All dates" }],
    },
  );
});
