/**
 * Shared table definitions so each page and its export show the same columns, labels and definitions.
 */
import type { Column } from "@/lib/export";
import type { Role } from "@/lib/db/schema";
import { can } from "@/lib/auth/rbac";
import type { Dimension } from "./sales";

export const SALES_DIMENSIONS: { id: Dimension; label: string; needs?: "customers.pii" }[] = [
  { id: "product", label: "Product" },
  { id: "variant", label: "Variant" },
  { id: "collection", label: "Collection" },
  { id: "category", label: "Category" },
  { id: "size", label: "Size" },
  { id: "color", label: "Colour" },
  { id: "channel", label: "Channel" },
  { id: "state", label: "State" },
  { id: "country", label: "Country" },
  { id: "customer", label: "Customer", needs: "customers.pii" },
  { id: "discount_code", label: "Discount code" },
  { id: "gateway", label: "Payment method" },
  { id: "utm_source", label: "Traffic source (UTM)" },
  { id: "utm_campaign", label: "Campaign (UTM)" },
];

export const dimensionsFor = (role: Role) => SALES_DIMENSIONS.filter((d) => !d.needs || can(role, d.needs));

export function salesColumns(dimLabel: string, financials: boolean): Column[] {
  return [
    { key: "label", label: dimLabel, width: 34 },
    { key: "orders", label: "Orders", format: "integer" },
    { key: "units", label: "Units", format: "integer" },
    { key: "grossSales", label: "Gross sales", format: "money" },
    { key: "discounts", label: "Discounts", format: "money" },
    { key: "returns", label: "Returns", format: "money" },
    { key: "netSales", label: "Net sales", format: "money" },
    ...(financials
      ? ([
          { key: "cogs", label: "COGS", format: "money" },
          { key: "grossProfit", label: "Gross profit", format: "money" },
          { key: "grossMargin", label: "Margin", format: "percent" },
        ] as Column[])
      : []),
    { key: "unitsReturned", label: "Units returned", format: "integer" },
    { key: "discountRate", label: "Discount rate", format: "percent" },
  ];
}

export const SALES_DEFINITIONS = [
  "Gross sales: product sales before discounts, excluding tax and shipping.",
  "Net sales = gross sales − discounts − returns. Returns are counted on the refund date.",
  "Gross profit = net sales − cost of goods sold (cost captured when the order was imported). Lines without a cost are excluded from COGS and listed separately.",
  "Excluded: test orders and orders cancelled before payment.",
];
