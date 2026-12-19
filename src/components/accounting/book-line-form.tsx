"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { api } from "@/lib/client-api";

type Option = { value: string; label: string };
type Part = { key: number; accountCode: string; amount: string };
let seq = 0;

/**
 * Books a bank statement line that has no ledger entry yet and reconciles it. Parts carry the statement's sign:
 * a RM 980 payout from a gateway with RM 20 fees is 1020 → 1,000 and 6200 → −20.
 */
export function BookLineForm({ lineId, amount, description, accounts, suggested }: { lineId: string; amount: number; description: string; accounts: Option[]; suggested?: string }) {
  const router = useRouter();
  const [memo, setMemo] = useState(description);
  const [parts, setParts] = useState<Part[]>(() => [{ key: ++seq, accountCode: suggested ?? "", amount: amount.toFixed(2) }]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const sum = parts.reduce((a, p) => a + Math.round((Number(p.amount) || 0) * 100), 0);
  const target = Math.round(amount * 100);
  const set = (key: number, patch: Partial<Part>) => setParts((ps) => ps.map((p) => (p.key === key ? { ...p, ...patch } : p)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api(`/api/accounting/statement-lines/${lineId}`, { body: { action: "book", description: memo, lines: parts.map((p) => ({ accountCode: p.accountCode, amount: Number(p.amount) })) } });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="mt-3 space-y-2 rounded-[var(--radius-lg)] bg-paper p-3">
      <Input value={memo} onChange={(e) => setMemo(e.target.value)} aria-label="Entry description" placeholder="Description" />
      {parts.map((p, i) => (
        <div key={p.key} className="flex items-center gap-2">
          <Select value={p.accountCode} onChange={(e) => set(p.key, { accountCode: e.target.value })} aria-label={`Account ${i + 1}`} className="min-w-0 flex-1">
            <option value="">Account…</option>
            {accounts.map((a) => (
              <option key={a.value} value={a.value}>
                {a.label}
              </option>
            ))}
          </Select>
          <Input type="number" step="0.01" inputMode="decimal" value={p.amount} onChange={(e) => set(p.key, { amount: e.target.value })} className="!w-32 px-3 text-right" aria-label={`Amount ${i + 1}`} />
          <button type="button" className="text-mist hover:text-negative" onClick={() => setParts((ps) => (ps.length > 1 ? ps.filter((x) => x.key !== p.key) : ps))} aria-label="Remove">
            <Trash2 size={14} />
          </button>
        </div>
      ))}
      <div className="flex flex-wrap items-center justify-between gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={() => setParts((ps) => [...ps, { key: ++seq, accountCode: "", amount: ((target - sum) / 100).toFixed(2) }])}>
          <Plus size={13} /> Split
        </Button>
        <span className={`num text-[11.5px] ${sum === target ? "text-positive" : "text-caution"}`}>
          {sum === target ? "Allocated in full" : `${Math.sign(target - sum) === Math.sign(target) ? "Left to allocate:" : "Over-allocated by"} RM ${(Math.abs(target - sum) / 100).toFixed(2)}`}
        </span>
      </div>
      {error && (
        <p role="alert" className="text-[11.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" size="sm" variant="primary" disabled={busy || sum !== target || parts.some((p) => !p.accountCode)}>
        {busy ? "Posting…" : "Post and reconcile"}
      </Button>
    </form>
  );
}
