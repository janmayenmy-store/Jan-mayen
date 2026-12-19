import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { audit } from "@/lib/audit";
import { can } from "@/lib/auth/rbac";
import { localDate } from "@/lib/dates";
import type { Column } from "@/lib/export";
import { listCustomers } from "@/lib/services/customers";

const query = z.object({
  q: z.string().max(100).optional(),
  segment: z.string().max(40).optional(),
  consent: z.enum(["subscribed", "not_subscribed"]).optional(),
  state: z.string().max(80).optional(),
  sort: z.enum(["spent", "orders", "recent", "clv", "name"]).optional(),
  format: zFormat.default("csv"),
});

/** Customer list export. Contact details are included only for roles with customers.pii; every export is audited. */
export const GET = route({ permission: "customers.export", query }, async ({ query, user, client }) => {
  const pii = can(user.role, "customers.pii");
  const { rows } = await listCustomers({ ...query, pii, page: 1, pageSize: 100_000 });
  const columns: Column[] = [
    { key: "name", label: pii ? "Name" : "Customer ref.", width: 24 },
    ...(pii ? [{ key: "email", label: "Email", width: 28 }, { key: "phone", label: "Phone", width: 16 }] : []),
    { key: "city", label: "City", width: 16 },
    { key: "state", label: "State", width: 16 },
    { key: "segment", label: "Segment", width: 12 },
    { key: "orders", label: "Orders", format: "integer" },
    { key: "spent", label: "Spent (RM, ex tax, after refunds)", format: "money" },
    { key: "aov", label: "Average order (RM)", format: "money" },
    { key: "clv", label: "CLV estimate (RM)", format: "money" },
    { key: "firstOrder", label: "First order", width: 12 },
    { key: "lastOrder", label: "Last order", width: 12 },
    { key: "marketing", label: "Email marketing", width: 14 },
    { key: "preferredCategory", label: "Buys mostly", width: 18 },
  ];
  const data = rows.map((r) => ({
    ...r,
    firstOrder: r.firstOrderAt ? localDate(r.firstOrderAt) : "",
    lastOrder: r.lastOrderAt ? localDate(r.lastOrderAt) : "",
    marketing: r.marketingState ?? "",
  }));
  await audit({ userId: user.id, action: "customers.export", entityType: "customer", entityId: "list", summary: `${rows.length} customers (${query.format}${pii ? ", with contact details" : ""})`, after: query, ...client });
  return tableResponse({ name: "Customers", columns, rows: data }, query.format, {
    title: "Customers",
    fileBase: "customers",
    notes: [
      "Spent = product sales after discounts plus shipping charged, excluding tax, minus refunds; cancelled and excluded orders are not counted.",
      "Use email addresses only for customers whose Email marketing state is SUBSCRIBED.",
    ],
  });
});
