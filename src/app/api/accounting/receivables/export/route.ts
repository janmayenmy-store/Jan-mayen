import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { can } from "@/lib/auth/rbac";
import { localDate } from "@/lib/dates";
import { customerRef } from "@/lib/services/customers";
import { receivables } from "@/lib/services/accounting";

export const GET = route({ permission: "accounting.view", query: z.object({ format: zFormat.default("csv") }) }, async ({ query, user }) => {
  const pii = can(user.role, "customers.pii");
  // Names only for roles allowed to see customer details; others get the stable customer reference.
  const rows = (await receivables()).map((r) => ({ ...r, customer: pii ? r.customer : r.customerId ? customerRef(r.customerId) : "Guest / unknown", processedAt: localDate(new Date(r.processedAt)) }));
  return tableResponse(
    {
      name: "Receivables",
      columns: [
        { key: "orderNumber", label: "Order", width: 12 },
        { key: "processedAt", label: "Order date", format: "date" },
        { key: "customer", label: "Customer", width: 22 },
        { key: "gateway", label: "Payment method", width: 18 },
        { key: "financialStatus", label: "Payment status", width: 16 },
        { key: "total", label: "Order total (RM)", format: "money" },
        { key: "received", label: "Received (RM)", format: "money" },
        { key: "outstanding", label: "Outstanding (RM)", format: "money" },
        { key: "ageDays", label: "Age (days)", format: "integer" },
      ],
      rows,
    },
    query.format,
    { title: "Customer receivables", fileBase: "receivables", meta: [{ label: "As at", value: localDate() }], notes: ["Orders counted in sales whose payment Shopify has not recorded as received in full."] },
  );
});
