"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

/** Receive a shipped transfer, line by line; anything short is written off as transit loss. */
export function ReceiveTransferForm({ id, lines }: { id: string; lines: { id: string; label: string; sku: string | null; quantity: number }[] }) {
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(l.quantity)])));
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const short = lines.reduce((a, l) => a + Math.max(0, l.quantity - (Number(qty[l.id]) || 0)), 0);
  const invalid = lines.some((l) => {
    const v = Number(qty[l.id]);
    return qty[l.id] === "" || !Number.isInteger(v) || v < 0 || v > l.quantity;
  });

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (short > 0 && !window.confirm(`${short} unit${short === 1 ? "" : "s"} will be recorded as lost in transit and written off at average cost. Continue?`)) return;
    setBusy(true);
    setError(null);
    try {
      await api(`/api/inventory/transfers/${id}`, { body: { action: "receive", received: Object.fromEntries(lines.map((l) => [l.id, Number(qty[l.id])])) } });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead>
            <tr>
              <th>Product</th>
              <th className="text-right">Shipped</th>
              <th className="text-right" style={{ width: 130 }}>
                Arrived
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => (
              <tr key={l.id}>
                <td>
                  {l.label}
                  <div className="num text-[11.5px] text-mist">{l.sku ?? "No SKU"}</div>
                </td>
                <td className="num text-right">{l.quantity}</td>
                <td>
                  <Input type="number" min={0} max={l.quantity} step={1} className="px-3 text-right" value={qty[l.id]} onChange={(e) => setQty((q) => ({ ...q, [l.id]: e.target.value }))} aria-label={`Arrived quantity for ${l.label}`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {short > 0 && <p className="text-[12.5px] text-caution">{short} unit{short === 1 ? "" : "s"} short: they will be written off to 5010 Inventory shrinkage when you receive.</p>}
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || invalid}>
        {busy ? "Receiving…" : "Receive transfer"}
      </Button>
    </form>
  );
}
