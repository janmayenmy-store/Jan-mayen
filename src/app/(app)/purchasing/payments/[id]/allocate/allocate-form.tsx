"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button } from "@/components/ui";
import { api } from "@/lib/client-api";
import { AllocationTable, allocationPayload, cents, invalidAllocations, rm, type OpenInvoice } from "../../allocation-table";

/** Spreads a payment's unallocated credit over the supplier's open invoices. */
export function AllocateForm({ paymentId, supplierId, unallocated, invoices, today }: { paymentId: string; supplierId: string; unallocated: number; invoices: OpenInvoice[]; today: string }) {
  const router = useRouter();
  const [alloc, setAlloc] = useState<Record<string, string>>({});
  const [settle, setSettle] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const allocated = invoices.reduce((a, i) => a + (Number(alloc[i.id]) || 0), 0);
  const left = cents(unallocated) - cents(allocated);
  const bad = invalidAllocations(invoices, alloc, settle);

  function oldestFirst() {
    let remaining = cents(unallocated);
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
    try {
      await api(`/api/purchasing/payments/${paymentId}/allocate`, { body: { allocations: allocationPayload(invoices, alloc, settle) } });
      router.push(`/purchasing/payments?supplier=${supplierId}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <AllocationTable invoices={invoices} alloc={alloc} setAlloc={setAlloc} settle={settle} setSettle={setSettle} today={today} emptyText="This supplier has no open invoices to allocate to." />
        {invoices.length > 0 && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-[12.5px]">
            <Button type="button" variant="ghost" size="sm" onClick={oldestFirst}>
              Allocate oldest first
            </Button>
            <span className="num text-graphite">
              Unallocated {rm(unallocated)} · {left >= 0 ? `left after this ${rm(left / 100)}` : <span className="text-negative">over by {rm(-left / 100)}</span>}
            </span>
          </div>
        )}
      </div>
      {bad.length > 0 && <p className="text-[12.5px] text-negative">Check the amount on {bad.map((i) => i.supplierInvoiceNo).join(", ")}.</p>}
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || allocated <= 0 || left < 0 || bad.length > 0}>
        {busy ? "Saving…" : "Allocate"}
      </Button>
    </form>
  );
}
