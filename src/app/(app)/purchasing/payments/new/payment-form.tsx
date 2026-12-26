"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";
import { AllocationTable, allocationPayload, cents, invalidAllocations, rm, type OpenInvoice } from "../allocation-table";

export type SupplierVoucherValues = {
  supplierId: string;
  bankAccountId: string;
  plannedDate: string;
  amount: number;
  note?: string | null;
  allocations: { supplierInvoiceId: string; amount: number; settle?: boolean }[];
};

/**
 * Supplier payment voucher: pick the bank account, enter the amount, allocate it across the supplier's open invoices.
 * Saved as a draft voucher; nothing is posted until it is approved, paid at the bank and marked paid.
 */
export function PaymentForm({
  suppliers,
  banks,
  invoices,
  initialSupplier,
  initialInvoice,
  today,
  voucherId,
  initial,
}: {
  suppliers: { value: string; label: string }[];
  banks: { value: string; label: string }[];
  invoices: OpenInvoice[];
  initialSupplier?: string;
  initialInvoice?: string;
  today: string;
  /** Editing a draft or rejected voucher. */
  voucherId?: string;
  initial?: SupplierVoucherValues;
}) {
  const router = useRouter();
  const pre = invoices.find((i) => i.id === initialInvoice);
  const [supplierId, setSupplierId] = useState(initial?.supplierId ?? pre?.supplierId ?? initialSupplier ?? "");
  const [plannedDate, setPlannedDate] = useState(initial?.plannedDate ?? today);
  const [bankAccountId, setBankAccountId] = useState(initial?.bankAccountId ?? banks[0]?.value ?? "");
  const [amount, setAmount] = useState(initial ? initial.amount.toFixed(2) : pre ? pre.outstanding.toFixed(2) : "");
  const [note, setNote] = useState(initial?.note ?? "");
  const [alloc, setAlloc] = useState<Record<string, string>>(
    initial ? Object.fromEntries(initial.allocations.map((a) => [a.supplierInvoiceId, a.amount.toFixed(2)])) : pre ? { [pre.id]: pre.outstanding.toFixed(2) } : {},
  );
  const [settle, setSettle] = useState<Record<string, boolean>>(initial ? Object.fromEntries(initial.allocations.filter((a) => a.settle).map((a) => [a.supplierInvoiceId, true])) : {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mine = useMemo(() => invoices.filter((i) => i.supplierId === supplierId), [invoices, supplierId]);
  const allocated = mine.reduce((a, i) => a + (Number(alloc[i.id]) || 0), 0);
  const unallocated = cents(Number(amount) || 0) - cents(allocated);
  const overInvoice = invalidAllocations(mine, alloc, settle);

  function chooseSupplier(id: string) {
    setSupplierId(id);
    setAlloc({});
    setSettle({});
  }

  /** Spreads the amount over invoices, oldest due date first. */
  function allocateOldestFirst() {
    let left = cents(Number(amount) || 0);
    const next: Record<string, string> = {};
    for (const i of mine) {
      const take = Math.min(left, cents(i.outstanding));
      if (take > 0) next[i.id] = (take / 100).toFixed(2);
      left -= take;
    }
    setAlloc(next);
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const values = { supplierId, plannedDate, bankAccountId, amount: Number(amount), note: note.trim() || null, allocations: allocationPayload(mine, alloc, settle) };
      const res = await api<{ redirect?: string }>(voucherId ? `/api/vouchers/${voucherId}` : "/api/vouchers", {
        method: voucherId ? "PUT" : "POST",
        body: voucherId ? values : { kind: "supplier", ...values },
      });
      router.push(res?.redirect ?? "/accounting/vouchers");
      router.refresh();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Supplier *" error={errors.supplierId}>
          <Select value={supplierId} onChange={(e) => chooseSupplier(e.target.value)} required>
            <option value="" disabled>
              Choose…
            </option>
            {suppliers.map((s) => (
              <option key={s.value} value={s.value}>
                {s.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Pay from *" error={errors.bankAccountId}>
          <Select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} required>
            {banks.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Planned payment date *" hint="The actual date and the bank's reference are entered when it is marked paid" error={errors.plannedDate}>
          <Input type="date" value={plannedDate} onChange={(e) => setPlannedDate(e.target.value)} required />
        </Field>
        <Field label="Amount to pay (RM) *" error={errors.amount}>
          <Input type="number" step="0.01" min="0.01" className="text-right" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </Field>
        <Field label="Note for the approver" error={errors.note} className="sm:col-span-2">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>

      {supplierId && (
        <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
          <AllocationTable invoices={mine} alloc={alloc} setAlloc={setAlloc} settle={settle} setSettle={setSettle} today={today} emptyText="No posted, unpaid invoices for this supplier. The payment will be an advance." />
          {mine.length > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line px-3 py-2 text-[12.5px]">
              <span className="flex gap-2">
                <Button type="button" variant="ghost" size="sm" onClick={allocateOldestFirst} disabled={!(Number(amount) > 0)}>
                  Allocate oldest first
                </Button>
                <Button type="button" variant="ghost" size="sm" onClick={() => setAmount(allocated.toFixed(2))} disabled={allocated <= 0}>
                  Amount = allocations
                </Button>
              </span>
              <span className="num text-graphite">
                Allocated {rm(allocated)} · {unallocated >= 0 ? `unallocated ${rm(unallocated / 100)}` : <span className="text-negative">over by {rm(-unallocated / 100)}</span>}
              </span>
            </div>
          )}
        </div>
      )}
      {overInvoice.length > 0 && <p className="text-[12.5px] text-negative">Check the amount on {overInvoice.map((i) => i.supplierInvoiceNo).join(", ")}: more than outstanding, or too large an exchange difference.</p>}
      {unallocated > 0 && mine.length > 0 && <Notice tone="caution">{rm(unallocated / 100)} is not allocated to an invoice. Once paid, it is held as a credit with the supplier and can be allocated later from the payments list.</Notice>}

      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || !supplierId || unallocated < 0 || overInvoice.length > 0 || banks.length === 0}>
        {busy ? "Saving…" : voucherId ? "Save voucher" : "Save as draft voucher"}
      </Button>
    </form>
  );
}
