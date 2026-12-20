"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const monthName = (ym: string) => `${MONTHS[Number(ym.slice(5, 7)) - 1] ?? ""} ${ym.slice(0, 4)}`;

/**
 * Posts the month's depreciation. Runs go month by month, so once the first run exists the month is fixed
 * to the one after the latest run; before that, any started month may begin the sequence.
 */
export function DepreciationRunForm({ next, current }: { next: string | null; current: string }) {
  const router = useRouter();
  const [month, setMonth] = useState((next ?? current).slice(0, 7));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const future = month > current.slice(0, 7);

  async function run(e: React.FormEvent) {
    e.preventDefault();
    if (!window.confirm(`Post depreciation for ${monthName(month)}? It is dated the last day of the month.`)) return;
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api<{ message?: string }>("/api/accounting/assets/depreciation", { body: { period: month } });
      setMessage(res?.message ?? "Posted");
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not post the run");
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={run} className="space-y-3">
      <div className="flex flex-wrap items-end gap-3">
        <Field label="Month" hint={next ? "The month after the latest run" : "The first month to depreciate; later runs follow month by month"}>
          <Input type="month" value={month} onChange={(e) => setMonth(e.target.value)} disabled={!!next} max={current.slice(0, 7)} required />
        </Field>
        <Button type="submit" variant="primary" disabled={busy || future || !month}>
          {busy ? "Posting…" : "Run depreciation"}
        </Button>
      </div>
      {future && <p className="text-[12.5px] text-graphite">This month has not started yet; it can be depreciated from its first day.</p>}
      {message && <p className="text-[12.5px] font-medium text-positive">{message}</p>}
      {error && <p className="text-[12.5px] font-medium text-negative">{error}</p>}
    </form>
  );
}
