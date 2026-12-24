"use client";

import { useState } from "react";
import { ExportLinks } from "@/components/export-links";
import { Input, Table } from "@/components/ui";
import { formatMYR } from "@/lib/money";
import { NO_ENTRIES, pct, sst02Totals, type Sst02Entries, type Sst02Figures } from "@/lib/sst/sst02";

type NumKey = Exclude<keyof Sst02Entries, "creditNoteTax">;

/**
 * Items 11 to 16 of the SST-02 return. The ERP fills item 11 and 13(a) from Shopify; the preparer enters what
 * the ERP does not track, and the totals follow the form's formulas. The export carries the entries.
 */
export function Sst02Worksheet({ figures, exportHref }: { figures: Sst02Figures; exportHref: string }) {
  const [raw, setRaw] = useState<Record<string, string>>({});
  const num = (k: string) => {
    const v = Number(raw[k]);
    return raw[k] !== undefined && raw[k] !== "" && Number.isFinite(v) && v >= 0 ? v : null;
  };
  const entries: Sst02Entries = {
    ...NO_ENTRIES,
    cards: num("cards") ?? 0,
    creditNoteTax: raw.creditNoteTax === undefined || raw.creditNoteTax === "" ? null : (num("creditNoteTax") ?? 0),
    salesTaxDeduction: num("salesTaxDeduction") ?? 0,
    serviceTaxDeduction: num("serviceTaxDeduction") ?? 0,
    badDebtRelief: num("badDebtRelief") ?? 0,
    salesTaxAdjustment: num("salesTaxAdjustment") ?? 0,
    penaltyPct: num("penaltyPct") ?? 0,
  };
  const t = sst02Totals(figures, entries);
  const query = new URLSearchParams();
  for (const k of ["cards", "salesTaxDeduction", "serviceTaxDeduction", "badDebtRelief", "salesTaxAdjustment", "penaltyPct"] as NumKey[]) if (entries[k]) query.set(k, String(entries[k]));
  if (entries.creditNoteTax !== null) query.set("creditNoteTax", String(entries.creditNoteTax));
  const href = query.size ? `${exportHref}&${query}` : exportHref;

  const field = (k: string, label: string, opts: { placeholder?: string; integer?: boolean } = {}) => (
    <Input
      value={raw[k] ?? ""}
      onChange={(e) => setRaw((r) => ({ ...r, [k]: e.target.value }))}
      inputMode={opts.integer ? "numeric" : "decimal"}
      placeholder={opts.placeholder ?? "0.00"}
      className="h-9 max-w-36 text-right"
      aria-label={label}
      aria-invalid={raw[k] !== undefined && raw[k] !== "" && num(k) === null}
    />
  );
  const row = (item: string, label: string, value: React.ReactNode, source: React.ReactNode, total = false) => (
    <tr key={item} className={total ? "font-semibold" : undefined}>
      <td className="num w-16">{item}</td>
      <td>{label}</td>
      <td className="r num">{value}</td>
      <td className="text-[12px] text-mist">{source}</td>
    </tr>
  );

  return (
    <div className="space-y-4">
      <Table>
        <thead>
          <tr>
            <th>Item</th>
            <th>Part B2</th>
            <th className="r">RM</th>
            <th>Source</th>
          </tr>
        </thead>
        <tbody>
          {t.item11.map((x) =>
            x.rate === null
              ? row(
                  "11(e)",
                  `${x.label}: number of cards × RM 25`,
                  <div className="flex items-center justify-end gap-2">
                    {field("cards", "11(e) number of cards", { placeholder: "0", integer: true })}
                    <span>{formatMYR(x.tax)}</span>
                  </div>,
                  "Not tracked in the ERP; enter if any",
                )
              : row(
                  x.item.replace(/^11(.)$/, "11($1)"),
                  `${x.label}: ${formatMYR(x.base)} at ${pct(x.rate)}`,
                  formatMYR(x.tax),
                  <>
                    Value from Shopify orders charged {pct(x.rate)}
                    {x.taxCharged !== null && Math.abs(x.taxCharged - x.tax) >= 0.005 ? `; Shopify charged ${formatMYR(x.taxCharged)}` : ""}
                  </>,
                ),
          )}
          {row("12", "Total Value of Tax Payable", formatMYR(t.item12), figures.kind === "sales_tax" ? "11(a) + 11(b)" : "11(c) + 11(d) + 11(e)", true)}
          {row("13(a)", "Tax Deduction from Credit Note", field("creditNoteTax", "13(a) tax deduction from credit note", { placeholder: figures.creditNoteTax.toFixed(2) }), `ERP: ${formatMYR(figures.creditNoteTax)} tax refunded on Shopify refunds in the period; confirm a credit note was issued for each. Type a figure to replace it.`)}
          {row("13(b)", "Sales Tax Deduction", field("salesTaxDeduction", "13(b) sales tax deduction"), "Not tracked in the ERP")}
          {row("13(c)", "Service Tax Deduction", field("serviceTaxDeduction", "13(c) service tax deduction"), "Not tracked in the ERP")}
          {row("13(d)", "Total Tax Value of Bad Debt Relief", field("badDebtRelief", "13(d) bad debt relief"), "Not tracked in the ERP. The form's formula for item 14 does not include 13(d); check with your tax agent how it is claimed")}
          {row("13A", "Adjustment under Sales Tax Deduction", field("salesTaxAdjustment", "13A adjustment under sales tax deduction"), "Not tracked in the ERP")}
          {row("14", "Total Tax Payable Before Penalty Imposed", formatMYR(t.item14), "(12) − (13a) − (13b) − (13c) − (13A)", true)}
          {row(
            "15",
            "Penalty Rate / Penalty Amount",
            <div className="flex items-center justify-end gap-2">
              {field("penaltyPct", "15 penalty rate (%)", { placeholder: "0 %" })}
              <span>{formatMYR(t.item15.amount)}</span>
            </div>,
            "Only if the return or payment is late: the rate Customs applies",
          )}
          {row("16", "Total of Tax Payable Inclusive Penalty", formatMYR(t.item16), "(14) + (15)", true)}
        </tbody>
      </Table>
      <div className="flex flex-wrap items-center gap-3 px-5 pb-5">
        <ExportLinks href={href} formats={["xlsx", "pdf"]} label="Export SST-02" />
        <span className="text-[12px] text-mist">The export lists every item, with what you entered and what the ERP does not fill.</span>
      </div>
    </div>
  );
}
