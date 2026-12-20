/**
 * SST summary export: tax charged on Shopify orders in a period, by tax line, less tax refunded, from the same
 * figures as Accounting → SST & e-Invoice. Shopify computes the tax; the ERP does not recalculate it.
 */
import { formatPeriod, type Period } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";
import { sstSummary } from "./accounting";

export async function sstDoc(p: Period): Promise<ReportDoc> {
  const s = await sstSummary(p);
  return {
    title: "SST summary",
    meta: [
      { label: "Period", value: formatPeriod(p) },
      { label: "SST registered", value: s.sstRegistered ? `Yes${s.sstNo ? ` (${s.sstNo})` : ""}` : "No" },
    ],
    kpis: [
      { label: "Tax charged", value: s.taxCollected, format: "money" },
      { label: "Tax refunded", value: s.taxRefunded, format: "money" },
      { label: "Net tax", value: s.netTax, format: "money" },
      { label: "Net sales", value: s.netSales, format: "money" },
    ],
    sheets: [
      {
        name: "Tax lines",
        columns: [
          { key: "title", label: "Tax line", width: 30 },
          { key: "rate", label: "Rate", format: "percent" },
          { key: "orders", label: "Orders", format: "integer" },
          { key: "tax", label: "Tax charged", format: "money" },
        ],
        rows: [
          ...s.lines,
          { title: "Tax charged", kind: "total", tax: s.taxCollected },
          { title: "Less: tax refunded in the period", tax: -s.taxRefunded },
          { title: "Net tax", kind: "total", tax: s.netTax },
        ],
      },
      {
        name: "Sales",
        columns: [
          { key: "label", label: "", width: 40 },
          { key: "amount", label: "RM", format: "money" },
        ],
        rows: [
          { label: "Net sales in the period", amount: s.netSales },
          { label: "Of which on orders charged tax", amount: s.taxedSales },
        ],
      },
    ],
    notes: [s.note, "Tax charged is on orders placed in the period; refunds are counted in the period they were made."],
  };
}
