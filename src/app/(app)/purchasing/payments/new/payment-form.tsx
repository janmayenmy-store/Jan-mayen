"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";

type OpenInvoice = { id: string; supplierId: string; internalNo: string; supplierInvoiceNo: string; dueDate: string; outstanding: number };

const rm = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const cents = (n: number) => Math.round(n * 100);

/** Supplier payment: pick the bank account, enter the amount, allocate it across the supplier's open invoices. */
export function PaymentForm({
  suppliers,
  banks,
  invoices,
  initialSupplier,
  initialInvoice,
  today,
}: {
  suppliers: { value: string; label: string }[];
  banks: { value: string; label: string }[];
  invoices: OpenInvoice[];
  initialSupplier?: string;
  initialInvoice?: string;
  today: string;
}) {
  const router = useRouter();
  const pre = invoices.find((i) => i.id === initialInvoice);
  const [supplierId, setSupplierId] = useState(pre?.supplierId ?? initialSupplier ?? "");
  const [paymentDate, setPaymentDate] = useState(today);
  const [bankAccountId, setBankAccountId] = useState(banks[0]?.value ?? "");
  const [amount, setAmount] = useState(pre ? pre.outstanding.toFixed(2) : "");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const [alloc, setAlloc] = useState<Record<string, string>>(pre ? { [pre.id]: pre.outstanding.toFixed(2) } : {});
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const mine = useMemo(() => invoices.filter((i) => i.supplierId === supplierId), [invoices, supplierId]);
  const allocated = mine.reduce((a, i) => a + (Number(alloc[i.id]) || 0), 0);
  const unallocated = cents(Number(amount) || 0) - cents(allocated);
  const overInvoice = mine.filter((i) => cents(Number(alloc[i.id]) || 0) > cents(i.outstanding));

  function chooseSupplier(id: string) {
    setSupplierId(id);
    setAlloc({});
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
      await api("/api/purchasing/payments", {
        body: {
          supplierId,
          paymentDate,
          bankAccountId,
          amount: Number(amount),
          reference: reference.trim() || null,
          note: note.trim() || null,
          allocations: mine.filter((i) => Number(alloc[i.id]) > 0).map((i) => ({ supplierInvoiceId: i.id, amount: Number(alloc[i.id]) })),
        },
      });
      router.push(`/purchasing/payments?supplier=${supplierId}`);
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
        <Field label="Paid from *" error={errors.bankAccountId}>
          <Select value={bankAccountId} onChange={(e) => setBankAccountId(e.target.value)} required>
            {banks.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Payment date *" error={errors.paymentDate}>
          <Input type="date" value={paymentDate} onChange={(e) => setPaymentDate(e.target.value)} required />
        </Field>
        <Field label="Amount paid (RM) *" error={errors.amount}>
          <Input type="number" step="0.01" min="0.01" className="text-right" value={amount} onChange={(e) => setAmount(e.target.value)} required />
        </Field>
        <Field label="Reference" hint="Bank transfer ref., cheque no." error={errors.reference}>
          <Input value={reference} onChange={(e) => setReference(e.target.value)} maxLength={80} />
        </Field>
        <Field label="Note" error={errors.note}>
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
        </Field>
      </div>

      {supplierId && (
        <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
          <table className="jm-table">
            <thead>
              <tr>
                <th>Invoice</th>
                <th>Due</th>
                <th className="text-right">Outstanding</th>
                <th className="text-right" style={{ width: 150 }}>
                  Pay now
                </th>
              </tr>
            </thead>
            <tbody>
              {mine.length === 0 ? (
                <tr>
                  <td colSpan={4} className="py-4 text-center text-[12.5px] text-mist">
                    No posted, unpaid invoices for this supplier. The payment will be recorded as an advance.
                  </td>
                </tr>
              ) : (
                mine.map((i) => (
                  <tr key={i.id}>
                    <td>
                      {i.supplierInvoiceNo}
                      <div className="num text-[11.5px] text-mist">{i.internalNo}</div>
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
                        aria-invalid={cents(Number(alloc[i.id]) || 0) > cents(i.outstanding)}
                        aria-label={`Amount for ${i.supplierInvoiceNo}`}
                      />
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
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
      {overInvoice.length > 0 && <p className="text-[12.5px] text-negative">More than outstanding on {overInvoice.map((i) => i.supplierInvoiceNo).join(", ")}.</p>}
      {unallocated > 0 && mine.length > 0 && <Notice tone="caution">{rm(unallocated / 100)} is not allocated to an invoice. It will be recorded as an advance to the supplier.</Notice>}

      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || !supplierId || unallocated < 0 || overInvoice.length > 0 || banks.length === 0}>
        {busy ? "Saving…" : "Record payment"}
      </Button>
    </form>
  );
}
