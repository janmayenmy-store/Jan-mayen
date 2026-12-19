import { z } from "zod";
import { route, zDate, zFormat, tableResponse, badRequest } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { formatPeriod } from "@/lib/dates";
import { salesBreakdown } from "@/lib/services/analytics/sales";
import { dimensionsFor, salesColumns, SALES_DEFINITIONS } from "@/lib/services/analytics/views";

export const GET = route({ permission: "sales.view", query: z.object({ dim: z.string().default("product"), from: zDate, to: zDate, format: zFormat.default("csv") }) }, async ({ user, query }) => {
  const dim = dimensionsFor(user.role).find((d) => d.id === query.dim);
  if (!dim) throw badRequest("Unknown or unavailable breakdown");
  const period = { start: query.from, end: query.to };
  const fin = can(user.role, "dashboard.financials") || can(user.role, "reports.financial");
  const rows = await salesBreakdown(period, dim.id, { limit: 10_000 });
  return tableResponse({ name: `Sales by ${dim.label}`, columns: salesColumns(dim.label, fin), rows }, query.format, {
    title: `Sales by ${dim.label.toLowerCase()}`,
    fileBase: `sales-by-${dim.id}-${query.from}-to-${query.to}`,
    meta: [
      { label: "Period", value: formatPeriod(period) },
      { label: "Source", value: "Orders, order lines and refunds synced from Shopify" },
    ],
    notes: SALES_DEFINITIONS,
  });
});
