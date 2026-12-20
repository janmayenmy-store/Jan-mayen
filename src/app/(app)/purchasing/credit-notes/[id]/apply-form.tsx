"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

export type CreditTarget = { id: string; supplierInvoiceNo: string; internalNo: string; dueDate: string; outstanding: number };

const rm = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cents = (n: number) => Math.round(n * 100);

/** Uses unspent credit against the supplier's open invoices. No ledger entry: the payable is already reduced. */
export function CreditApplyForm({ creditNoteId, free, invoices, today }: { creditNoteId: string; free: number; invoices: CreditTarget[]; today: string }) {
  const router = useRouter();
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const used = invoices.reduce((a, i) => a + cents(Number(alloc[i.id]) || 0), 0);
  const left = cents(free) - used;
  const bad = invoices.filter((i) => cents(Number(alloc[i.id]) || 0) > cents(i.outstanding) || Number(alloc[i.id]) < 0);

  function oldestFirst() {
    let remaining = cents(free);
    const next: Record<string, string> = {};
    for (const i of invoices) {
      const take = Math.min(remaining, cents(i.outstanding));
      if (take > 0) next[i.id] = (take / 100).toFixed(2);
      remaining -= take;
    }
    setAlloc(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api<{ message?: string }>(`/api/purchasing/credit-notes/${creditNoteId}`, {
        body: { action: "apply", allocations: invoices.filter((i) => Number(alloc[i.id]) > 0).map((i) => ({ supplierInvoiceId: i.id, amount: Number(alloc[i.id]) })) },
      });
      setMessage(res?.message ?? "Saved.");
      setAlloc({});
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  if (invoices.length === 0) return <p className="text-[12.5px] text-mist">This supplier has no open invoices. The credit stays available for their next invoice, or record a refund if they pay it back.</p>;

  return (
    <form onSubmit={submit} className="space-y-3">
      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead>
            <tr>
              <th>Invoice</th>
              <th>Due</th>
              <th className="text-right">Outstanding</th>
              <th className="text-right" style={{ width: 140 }}>
                Use (RM)
              </th>
            </tr>
          </thead>
          <tbody>
            {invoices.map((i) => (
              <tr key={i.id}>
                <td>
                  {i.supplierInvoiceNo}
                  <div className="num text-[11.5px] text-mist">{i.internalNo}</div>
                </td>
                <td className={i.dueDate < today ? "num font-semibold text-negative" : "num"}>{i.dueDate}</td>
                <td className="num text-right">{rm(i.outstanding)}</td>
                <td className="text-right">
                  <Input
                    type="number"
                    step="0.01"
                    min={0}
                    inputMode="decimal"
                    className="px-3 text-right"
                    aria-label={`Credit to use on ${i.supplierInvoiceNo}`}
                    aria-invalid={bad.includes(i)}
                    value={alloc[i.id] ?? ""}
                    onChange={(e) => setAlloc((a) => ({ ...a, [i.id]: e.target.value }))}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-[12.5px]">
          <Button type="button" variant="ghost" size="sm" onClick={oldestFirst}>
            Use on oldest first
          </Button>
          <span className="num text-graphite">{left >= 0 ? `Left after this ${rm(left / 100)}` : <span className="text-negative">Over by {rm(-left / 100)}</span>}</span>
        </div>
      </div>
      {bad.length > 0 && <p className="text-[12.5px] text-negative">More than is outstanding on {bad.map((i) => i.supplierInvoiceNo).join(", ")}.</p>}
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      {message && <p className="text-[12.5px] text-positive">{message}</p>}
      <Button type="submit" variant="primary" disabled={busy || used <= 0 || left < 0 || bad.length > 0}>
        {busy ? "Saving…" : "Use credit"}
      </Button>
    </form>
  );
}
