"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Select } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";
import { cn } from "@/lib/cn";

type Option = { value: string; label: string };
type Line = { key: number; accountCode: string; debit: string; credit: string; description: string; supplierId: string; customerEmail: string };

let seq = 0;
const blank = (): Line => ({ key: ++seq, accountCode: "", debit: "", credit: "", description: "", supplierId: "", customerEmail: "" });
const PAYABLE = "2000";
const RECEIVABLE = "1100";
const sen = (v: string) => Math.round((Number(v) || 0) * 100);
const rm = (s: number) => `RM ${(s / 100).toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/**
 * Manual journal with live debit/credit totals. The server re-checks balance, accounts, the period lock and
 * the control-account rules: a payables line names the supplier, a receivables line the customer, and either
 * needs a written reason.
 */
export function JournalForm({ accounts, suppliers, today, lockDate }: { accounts: Option[]; suppliers: Option[]; today: string; lockDate: string | null }) {
  const router = useRouter();
  const [date, setDate] = useState(today);
  const [description, setDescription] = useState("");
  const [controlReason, setControlReason] = useState("");
  const [lines, setLines] = useState<Line[]>(() => [blank(), blank()]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const debit = lines.reduce((a, l) => a + sen(l.debit), 0);
  const credit = lines.reduce((a, l) => a + sen(l.credit), 0);
  const diff = debit - credit;
  const set = (key: number, patch: Partial<Line>) => setLines((ls) => ls.map((l) => (l.key === key ? { ...l, ...patch } : l)));
  const locked = !!lockDate && date <= lockDate;
  const touchesControl = lines.some((l) => l.accountCode === PAYABLE || l.accountCode === RECEIVABLE);
  const missingParty = lines.some((l) => (l.accountCode === PAYABLE && !l.supplierId) || (l.accountCode === RECEIVABLE && !l.customerEmail.trim()));
  const reasonShort = touchesControl && controlReason.trim().length < 10;

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const used = lines.filter((l) => l.accountCode || l.debit || l.credit);
      const res = await api<{ id?: string; redirect?: string }>("/api/accounting/journal", {
        body: {
          date,
          description,
          controlReason: touchesControl ? controlReason.trim() : null,
          lines: used.map((l) => ({
            accountCode: l.accountCode,
            debit: l.debit ? Number(l.debit) : null,
            credit: l.credit ? Number(l.credit) : null,
            description: l.description || null,
            supplierId: l.accountCode === PAYABLE ? l.supplierId || null : null,
            customerEmail: l.accountCode === RECEIVABLE ? l.customerEmail.trim() || null : null,
          })),
        },
      });
      // Held for approval: the response points at the approval request.
      router.push(res.redirect ?? `/accounting/journal/${res.id}`);
      router.refresh();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Date *" error={errors.date} hint={locked ? `The books are locked up to ${lockDate}; choose a later date.` : undefined}>
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required aria-invalid={locked} />
        </Field>
        <Field label="Description *" error={errors.description} className="sm:col-span-2">
          <Input value={description} onChange={(e) => setDescription(e.target.value)} required placeholder="e.g. Partner capital introduced, depreciation for March" />
        </Field>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead>
            <tr>
              <th style={{ width: "38%" }}>Account</th>
              <th className="text-right" style={{ width: "15%" }}>
                Debit (RM)
              </th>
              <th className="text-right" style={{ width: "15%" }}>
                Credit (RM)
              </th>
              <th>Memo</th>
              <th className="w-10" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.key}>
                <td className="align-top">
                  <Select value={l.accountCode} onChange={(e) => set(l.key, { accountCode: e.target.value })} aria-label={`Line ${i + 1} account`}>
                    <option value="">Choose account…</option>
                    {accounts.map((a) => (
                      <option key={a.value} value={a.value}>
                        {a.label}
                      </option>
                    ))}
                  </Select>
                  {errors[`lines.${i}.accountCode`] && <span className="mt-1 block text-[11px] text-negative">{errors[`lines.${i}.accountCode`]}</span>}
                  {l.accountCode === PAYABLE && (
                    <Select className="mt-1.5" value={l.supplierId} onChange={(e) => set(l.key, { supplierId: e.target.value })} aria-label={`Line ${i + 1} supplier`} aria-invalid={!l.supplierId}>
                      <option value="">Supplier (required)…</option>
                      {suppliers.map((s) => (
                        <option key={s.value} value={s.value}>
                          {s.label}
                        </option>
                      ))}
                    </Select>
                  )}
                  {l.accountCode === RECEIVABLE && (
                    <Input
                      className="mt-1.5 px-3"
                      type="email"
                      value={l.customerEmail}
                      onChange={(e) => set(l.key, { customerEmail: e.target.value })}
                      placeholder="Customer email (required)"
                      aria-label={`Line ${i + 1} customer email`}
                      aria-invalid={!l.customerEmail.trim()}
                    />
                  )}
                  {errors[`lines.${i}.customerEmail`] && <span className="mt-1 block text-[11px] text-negative">{errors[`lines.${i}.customerEmail`]}</span>}
                </td>
                <td className="align-top">
                  <Input type="number" step="0.01" min="0" inputMode="decimal" className="px-3 text-right" value={l.debit} onChange={(e) => set(l.key, { debit: e.target.value, credit: e.target.value ? "" : l.credit })} aria-label={`Line ${i + 1} debit`} />
                </td>
                <td className="align-top">
                  <Input type="number" step="0.01" min="0" inputMode="decimal" className="px-3 text-right" value={l.credit} onChange={(e) => set(l.key, { credit: e.target.value, debit: e.target.value ? "" : l.debit })} aria-label={`Line ${i + 1} credit`} />
                </td>
                <td className="align-top">
                  <Input className="px-3" value={l.description} onChange={(e) => set(l.key, { description: e.target.value })} aria-label={`Line ${i + 1} memo`} />
                </td>
                <td className="align-top">
                  <button type="button" className="mt-2 text-mist hover:text-negative" onClick={() => setLines((ls) => (ls.length > 2 ? ls.filter((x) => x.key !== l.key) : ls))} aria-label="Remove line">
                    <Trash2 size={15} />
                  </button>
                </td>
              </tr>
            ))}
            <tr className="font-semibold">
              <td>
                <Button type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, blank()])}>
                  <Plus size={14} /> Add line
                </Button>
              </td>
              <td className="num text-right">{rm(debit)}</td>
              <td className="num text-right">{rm(credit)}</td>
              <td colSpan={2} className={cn("text-[12.5px]", diff === 0 && debit > 0 ? "text-positive" : "text-caution")}>
                {debit === 0 ? "Enter amounts" : diff === 0 ? "Balanced" : `Out by ${rm(Math.abs(diff))} (${diff > 0 ? "more debits" : "more credits"})`}
              </td>
            </tr>
          </tbody>
        </table>
      </div>

      {touchesControl && (
        <Field
          label="Reason for adjusting payables or receivables *"
          error={errors.controlReason}
          hint="Kept with the entry and in the audit log. Supplier bills and payments, and customer orders and receipts, should come from their own screens; use a journal only for what they cannot record."
        >
          <Input value={controlReason} onChange={(e) => setControlReason(e.target.value)} maxLength={500} placeholder="e.g. Opening supplier balance brought forward from the old system" aria-invalid={reasonShort} />
        </Field>
      )}

      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || diff !== 0 || debit === 0 || locked || missingParty || reasonShort}>
        {busy ? "Posting…" : "Post journal"}
      </Button>
    </form>
  );
}
