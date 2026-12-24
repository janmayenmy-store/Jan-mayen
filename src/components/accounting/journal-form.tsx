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
export type JournalDraft = { id: string; data: Record<string, unknown> };

const text = (v: unknown) => (v === null || v === undefined ? "" : String(v));

export function JournalForm({
  accounts,
  suppliers,
  today,
  lockDate,
  draft,
}: {
  accounts: Option[];
  suppliers: Option[];
  today: string;
  lockDate: string | null;
  /** Opened from a saved draft: its values fill the form, and posting removes it. */
  draft?: JournalDraft | null;
}) {
  const router = useRouter();
  const d = draft?.data ?? {};
  const [date, setDate] = useState(text(d.date) || today);
  const [description, setDescription] = useState(text(d.description));
  const [controlReason, setControlReason] = useState(text(d.controlReason));
  const [lines, setLines] = useState<Line[]>(() => {
    const saved = Array.isArray(d.lines) ? (d.lines as Record<string, unknown>[]) : [];
    const ls = saved.map((l) => ({
      ...blank(),
      accountCode: text(l?.accountCode),
      debit: text(l?.debit),
      credit: text(l?.credit),
      description: text(l?.description),
      supplierId: text(l?.supplierId),
      customerEmail: text(l?.customerEmail),
    }));
    while (ls.length < 2) ls.push(blank());
    return ls;
  });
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

  function values() {
    const used = lines.filter((l) => l.accountCode || l.debit || l.credit);
    return {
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
    };
  }

  /** Keeps the entry as typed, unbalanced or incomplete, without posting anything. */
  async function saveDraft() {
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const v = values();
      // Keep a partly filled line too: a draft holds what was typed.
      v.lines = lines
        .filter((l) => l.accountCode || l.debit || l.credit || l.description)
        .map((l) => ({ accountCode: l.accountCode, debit: l.debit ? Number(l.debit) : null, credit: l.credit ? Number(l.credit) : null, description: l.description || null, supplierId: l.supplierId || null, customerEmail: l.customerEmail.trim() || null }));
      v.controlReason = controlReason.trim() || null;
      await api(draft ? `/api/accounting/journal/drafts/${draft.id}` : "/api/accounting/journal/drafts", { method: draft ? "PUT" : "POST", body: v });
      router.push("/accounting/journal");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const res = await api<{ id?: string; redirect?: string }>("/api/accounting/journal", { body: { ...values(), ...(draft ? { draftId: draft.id } : {}) } });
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
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy || diff !== 0 || debit === 0 || locked || missingParty || reasonShort}>
          {busy ? "Posting…" : "Post journal"}
        </Button>
        <Button type="button" variant="secondary" disabled={busy} onClick={saveDraft}>
          {draft ? "Update draft" : "Save as draft"}
        </Button>
        <span className="text-[12px] text-mist">A draft can be unbalanced or incomplete; nothing is posted until you post it.</span>
      </div>
    </form>
  );
}
