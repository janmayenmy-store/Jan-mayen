import type { ColumnDef } from "@/components/forms/document-form";
import type { FieldDef } from "@/components/forms/entity-form";

export const CURRENCIES = ["MYR", "USD", "CNY", "HKD", "SGD", "IDR", "THB", "VND", "BDT", "INR", "PKR", "TRY", "EUR", "GBP", "JPY", "KRW", "TWD"];

export function poFields(suppliers: { value: string; label: string }[], rates: HeldRates = {}): FieldDef[] {
  return [
    { name: "supplierId", label: "Supplier", type: "select", required: true, options: suppliers, span: 2 },
    { name: "orderDate", label: "Order date", type: "date", required: true },
    { name: "expectedDate", label: "Expected delivery", type: "date", hint: "Used for the supplier's on-time rate" },
    { name: "currency", label: "Currency", type: "select", required: true, options: CURRENCIES.map((c) => ({ value: c, label: c })) },
    { name: "exchangeRate", label: "Exchange rate to MYR", type: "number", step: "0.000001", hint: rateHint(rates) },
    { name: "note", label: "Note to supplier", type: "textarea", span: 2, placeholder: "Delivery address, labelling, packing instructions…" },
  ];
}

export const PO_COLUMNS: ColumnDef[] = [
  { name: "variantId", label: "Product", type: "variant", width: "40%", fill: { unitCost: "cost" } },
  { name: "quantity", label: "Qty", type: "number", width: "90px" },
  { name: "unitCost", label: "Unit cost", type: "money", width: "130px" },
  { name: "description", label: "Supplier ref / note", type: "text" },
];

export type HeldRates = Record<string, { rate: number; rateDate: string }>;

/** The rate field for a currency: 1 for MYR, else the latest rate held under Exchange rates, else blank (to be entered). */
export const defaultRate = (currency: string | null | undefined, rates: HeldRates = {}) => {
  const c = currency || "MYR";
  return c === "MYR" ? "1" : rates[c] ? String(rates[c].rate) : "";
};

/** Supplier → its default currency for the document header, with that currency's rate (never one left over from another). */
export const currencyLinks = (suppliers: { value: string; currency: string }[], rates: HeldRates = {}) => [
  {
    field: "supplierId",
    values: Object.fromEntries(suppliers.map((s): [string, Record<string, string>] => [s.value, { currency: s.currency, exchangeRate: defaultRate(s.currency, rates) }])),
  },
];

/** A hint naming the rates a form was prefilled with, so nobody mistakes them for the document's own. */
export const rateHint = (rates: HeldRates) => {
  const list = Object.entries(rates).map(([c, r]) => `${c} ${r.rate} (${r.rateDate})`);
  return list.length ? `RM per 1 unit; required unless MYR. Prefilled from the latest held: ${list.join(", ")}. Use the rate for the document's date.` : "RM per 1 unit; required unless MYR. Rates held under Accounting → Exchange rates are prefilled.";
};
