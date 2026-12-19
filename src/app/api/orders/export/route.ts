import { z } from "zod";
import { route, zDate, zFormat, tableResponse } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { formatPeriod } from "@/lib/dates";
import { listOrders } from "@/lib/services/orders";

export const GET = route(
  {
    permission: "orders.view",
    query: z.object({ q: z.string().optional(), financial: z.string().optional(), fulfillment: z.string().optional(), excluded: z.enum(["only", "include", "hide"]).optional(), from: zDate.optional(), to: zDate.optional(), format: zFormat.default("csv") }),
  },
  async ({ user, query }) => {
    const pii = can(user.role, "customers.pii");
    const fin = can(user.role, "dashboard.financials");
    const period = query.from && query.to ? { start: query.from, end: query.to } : null;
    const { rows } = await listOrders({ ...query, period, pii }, { limit: 50_000, offset: 0 });
    return tableResponse(
      {
        name: "Orders",
        columns: [
          { key: "orderNumber", label: "Order" },
          { key: "processedAt", label: "Date", format: "datetime" },
          ...(pii ? [{ key: "customerName", label: "Customer" }] : []),
          { key: "channel", label: "Channel" },
          { key: "financialStatus", label: "Payment" },
          { key: "fulfillmentStatus", label: "Fulfilment" },
          { key: "grossSales", label: "Gross sales", format: "money" },
          { key: "discountAmount", label: "Discounts", format: "money" },
          { key: "netSales", label: "Sales after discounts", format: "money" },
          { key: "shippingIncome", label: "Shipping", format: "money" },
          { key: "totalTax", label: "Tax", format: "money" },
          { key: "totalPrice", label: "Total charged", format: "money" },
          { key: "totalRefunded", label: "Refunded", format: "money" },
          ...(fin ? [{ key: "cogs", label: "COGS", format: "money" as const }] : []),
          { key: "discountCodes", label: "Discount codes" },
          { key: "shipState", label: "State" },
          { key: "utmSource", label: "UTM source" },
          { key: "utmCampaign", label: "UTM campaign" },
          { key: "excludedReason", label: "Excluded because" },
        ],
        rows: rows.map((r) => ({ ...r, discountCodes: r.discountCodes.join(" "), cancelledAt: r.cancelledAt })),
      },
      query.format,
      { title: "Orders", fileBase: "orders", meta: [{ label: "Period", value: period ? formatPeriod(period) : "All dates" }, { label: "Source", value: "Orders synced from Shopify" }] },
    );
  },
);
