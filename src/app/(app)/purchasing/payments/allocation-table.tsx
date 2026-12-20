"use client";

import { Input } from "@/components/ui";

export type OpenInvoice = { id: string; supplierId: string; internalNo: string; supplierInvoiceNo: string; dueDate: string; outstanding: number; currency: string; foreignTotal: number };

export const rm = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const cents = (n: number) => Math.round(n * 100);

/** Mirrors the server's limit on an exchange difference when settling a foreign-currency invoice. */
export const MAX_FX_SHARE = 0.2;

/** Invoices the amount cannot be applied to as entered (more than outstanding, or too large an exchange gap). */
export function invalidAllocations(invoices: OpenInvoice[], alloc: Record<string, string>, settle: Record<string, boolean>) {
  return invoices.filter((i) => {
    const a = cents(Number(alloc[i.id]) || 0);
    if (settle[i.id]) return a <= 0 || Math.abs(cents(i.outstanding) - a) > cents(i.outstanding) * MAX_FX_SHARE;
    return a > cents(i.outstanding);
  });
}

export function allocationPayload(invoices: OpenInvoice[], alloc: Record<string, string>, settle: Record<string, boolean>) {
  return invoices.filter((i) => Number(alloc[i.id]) > 0).map((i) => ({ supplierInvoiceId: i.id, amount: Number(alloc[i.id]), settle: i.currency !== "MYR" && !!settle[i.id] }));
}

/**
 * Per-invoice amounts to apply. A foreign-currency invoice can be settled in full by a ringgit amount that
 * differs from the ringgit booked; the gap is shown here and posted as a realised exchange gain or loss.
 */
export function AllocationTable({
  invoices,
  alloc,
  setAlloc,
  settle,
  setSettle,
  today,
  emptyText,
}: {
  invoices: OpenInvoice[];
  alloc: Record<string, string>;
  setAlloc: (fn: (a: Record<string, string>) => Record<string, string>) => void;
  settle: Record<string, boolean>;
  setSettle: (fn: (s: Record<string, boolean>) => Record<string, boolean>) => void;
  today: string;
  emptyText: string;
}) {
  const bad = new Set(invalidAllocations(invoices, alloc, settle).map((i) => i.id));
  return (
    <table className="jm-table">
      <thead>
        <tr>
          <th>Invoice</th>
          <th>Due</th>
          <th className="text-right">Outstanding</th>
          <th className="text-right" style={{ width: 150 }}>
            Pay now (RM)
          </th>
        </tr>
      </thead>
      <tbody>
        {invoices.length === 0 ? (
          <tr>
            <td colSpan={4} className="py-4 text-center text-[12.5px] text-mist">
              {emptyText}
            </td>
          </tr>
        ) : (
          invoices.map((i) => {
            const foreign = i.currency !== "MYR";
            const fx = settle[i.id] ? cents(i.outstanding) - cents(Number(alloc[i.id]) || 0) : 0;
            return (
              <tr key={i.id}>
                <td>
                  {i.supplierInvoiceNo}
                  <div className="num text-[11.5px] text-mist">
                    {i.internalNo}
                    {foreign && ` · ${i.currency} ${i.foreignTotal.toLocaleString("en-MY", { minimumFractionDigits: 2 })}`}
                  </div>
                </td>
                <td className={i.dueDate < today ? "num font-semibold text-negative" : "num"}>{i.dueDate}</td>
                <td className="num text-right">{rm(i.outstanding)}</td>
                <td>
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    className="text-right"
                    value={alloc[i.id] ?? ""}
                    onChange={(e) => setAlloc((a) => ({ ...a, [i.id]: e.target.value }))}
                    aria-invalid={bad.has(i.id)}
                    aria-label={`Amount for ${i.supplierInvoiceNo}`}
                  />
                  {foreign && (
                    <label className="mt-1 flex items-center gap-1.5 text-[11.5px] text-graphite">
                      <input type="checkbox" checked={!!settle[i.id]} onChange={(e) => setSettle((s) => ({ ...s, [i.id]: e.target.checked }))} />
                      Settles the invoice in full
                    </label>
                  )}
                  {settle[i.id] && fx !== 0 && (
                    <div className={bad.has(i.id) ? "text-[11px] text-negative" : "text-[11px] text-mist"}>
                      Exchange {fx > 0 ? "gain" : "loss"} {rm(Math.abs(fx) / 100)}
                      {bad.has(i.id) && ` (over ${MAX_FX_SHARE * 100}%)`}
                    </div>
                  )}
                </td>
              </tr>
            );
          })
        )}
      </tbody>
    </table>
  );
}
