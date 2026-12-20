import type { ColumnDef } from "@/components/forms/document-form";
import type { FieldDef } from "@/components/forms/entity-form";

export const CURRENCIES = ["MYR", "USD", "CNY", "HKD", "SGD", "IDR", "THB", "VND", "BDT", "INR", "PKR", "TRY", "EUR", "GBP", "JPY", "KRW", "TWD"];

export function poFields(suppliers: { value: string; label: string }[]): FieldDef[] {
  return [
    { name: "supplierId", label: "Supplier", type: "select", required: true, options: suppliers, span: 2 },
    { name: "orderDate", label: "Order date", type: "date", required: true },
    { name: "expectedDate", label: "Expected delivery", type: "date", hint: "Used for the supplier's on-time rate" },
    { name: "currency", label: "Currency", type: "select", required: true, options: CURRENCIES.map((c) => ({ value: c, label: c })) },
    { name: "exchangeRate", label: "Exchange rate to MYR", type: "number", step: "0.000001", hint: "RM per 1 unit of the order currency; required unless MYR" },
    { name: "note", label: "Note to supplier", type: "textarea", span: 2, placeholder: "Delivery address, labelling, packing instructions…" },
  ];
}

export const PO_COLUMNS: ColumnDef[] = [
  { name: "variantId", label: "Product", type: "variant", width: "40%", fill: { unitCost: "cost" } },
  { name: "quantity", label: "Qty", type: "number", width: "90px" },
  { name: "unitCost", label: "Unit cost", type: "money", width: "130px" },
  { name: "description", label: "Supplier ref / note", type: "text" },
];

/** The rate field for a currency: 1 for MYR, blank (to be entered) for anything else. */
export const defaultRate = (currency: string | null | undefined) => ((currency || "MYR") === "MYR" ? "1" : "");

/** Supplier → its default currency for the document header, clearing a rate that belonged to another currency. */
export const currencyLinks = (suppliers: { value: string; currency: string }[]) => [
  { field: "supplierId", values: Object.fromEntries(suppliers.map((s): [string, Record<string, string>] => [s.value, { currency: s.currency, exchangeRate: defaultRate(s.currency) }])) },
];
