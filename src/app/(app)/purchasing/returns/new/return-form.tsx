"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Textarea } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";

export type ReturnLine = { id: string; label: string; sku: string | null; received: number; returned: number; unitCost: number };

const rm = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Quantities to send back per receipt line. Saved as a draft; nothing leaves stock until it is posted. */
export function ReturnForm({ goodsReceiptId, lines, today, minDate }: { goodsReceiptId: string; lines: ReturnLine[]; today: string; minDate: string }) {
  const router = useRouter();
  const [qty, setQty] = useState<Record<string, string>>({});
  const [returnDate, setReturnDate] = useState(today);
  const [reason, setReason] = useState("");
  const [note, setNote] = useState("");
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const over = lines.filter((l) => (Number(qty[l.id]) || 0) > l.received - l.returned || (qty[l.id] !== undefined && qty[l.id] !== "" && !/^\d+$/.test(qty[l.id])));
  const units = lines.reduce((a, l) => a + (Number(qty[l.id]) || 0), 0);
  const value = lines.reduce((a, l) => a + (Number(qty[l.id]) || 0) * l.unitCost, 0);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const res = await api<{ id: string }>("/api/purchasing/returns", {
        body: {
          goodsReceiptId,
          returnDate,
          reason,
          note: note.trim() || null,
          lines: lines.filter((l) => Number(qty[l.id]) > 0).map((l) => ({ goodsReceiptLineId: l.id, quantity: Number(qty[l.id]) })),
        },
      });
      router.push(`/purchasing/returns/${res.id}`);
      router.refresh();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Return date *" error={errors.returnDate}>
          <Input type="date" value={returnDate} min={minDate} max={today} onChange={(e) => setReturnDate(e.target.value)} required />
        </Field>
        <Field label="Reason *" error={errors.reason} className="sm:col-span-2" hint="Shown to whoever posts it and on the supplier's credit request">
          <Input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Faulty stitching on 6 pieces, wrong colour sent" required />
        </Field>
      </div>

      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead>
            <tr>
              <th>Item</th>
              <th className="text-right">Received</th>
              <th className="text-right">Already returned</th>
              <th className="text-right">Supplier price</th>
              <th className="text-right" style={{ width: 130 }}>
                Return now
              </th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l) => {
              const left = l.received - l.returned;
              const bad = over.includes(l);
              return (
                <tr key={l.id}>
                  <td>
                    {l.label}
                    <div className="num text-[11.5px] text-mist">{l.sku ?? "no SKU"}</div>
                  </td>
                  <td className="num text-right">{l.received}</td>
                  <td className="num text-right">{l.returned || "—"}</td>
                  <td className="num text-right">{rm(l.unitCost)}</td>
                  <td className="text-right">
                    {left > 0 ? (
                      <Input
                        type="number"
                        min={0}
                        max={left}
                        step={1}
                        inputMode="numeric"
                        className="px-3 text-right"
                        aria-label={`Units of ${l.label} to return`}
                        aria-invalid={bad}
                        placeholder={`max ${left}`}
                        value={qty[l.id] ?? ""}
                        onChange={(e) => setQty((q) => ({ ...q, [l.id]: e.target.value }))}
                      />
                    ) : (
                      <span className="text-[12px] text-mist">All returned</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
        <div className="flex items-center justify-end border-t border-line px-3 py-2 text-[12.5px]">
          <span className="num text-graphite">
            {units} unit{units === 1 ? "" : "s"} · {rm(value)} at the supplier&apos;s price
          </span>
        </div>
      </div>

      <Field label="Note" error={errors.note}>
        <Textarea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Courier, return authorisation number, who agreed it at the supplier" />
      </Field>

      {over.length > 0 && <p className="text-[12.5px] text-negative">More than is left to return on {over.map((l) => l.label).join(", ")}.</p>}
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || units <= 0 || over.length > 0}>
        {busy ? "Saving…" : "Save draft return"}
      </Button>
    </form>
  );
}
