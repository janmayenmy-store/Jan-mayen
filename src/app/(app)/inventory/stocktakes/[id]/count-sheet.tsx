"use client";

import { ScanLine } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useRef, useState } from "react";
import { Button, Input, Select } from "@/components/ui";
import { api } from "@/lib/client-api";

export type CountLine = {
  id: string;
  product: string;
  variant: string;
  sku: string | null;
  barcode: string | null;
  color: string | null;
  size: string | null;
  systemQty: number;
  currentQty: number;
  countedQty: number | null;
};

type Show = "all" | "uncounted" | "variance";

/** Count sheet: type counts or scan barcodes / SKUs (each scan adds one), save, then post. */
export function CountSheet({ id, lines, canPost }: { id: string; lines: CountLine[]; canPost: boolean }) {
  const router = useRouter();
  const saved = useMemo(() => Object.fromEntries(lines.map((l) => [l.id, l.countedQty == null ? "" : String(l.countedQty)])), [lines]);
  const [counts, setCounts] = useState<Record<string, string>>(saved);
  const [filter, setFilter] = useState("");
  const [show, setShow] = useState<Show>("all");
  const [blind, setBlind] = useState(false);
  const [scan, setScan] = useState("");
  const [lastScan, setLastScan] = useState<{ text: string; ok: boolean } | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const [busy, setBusy] = useState(false);
  const scanRef = useRef<HTMLInputElement>(null);

  const changed = lines.filter((l) => (counts[l.id] ?? "") !== saved[l.id]);
  const counted = lines.filter((l) => counts[l.id] !== "" && counts[l.id] != null);
  const invalid = lines.filter((l) => counts[l.id] !== "" && !(Number.isInteger(Number(counts[l.id])) && Number(counts[l.id]) >= 0));
  const variance = (l: CountLine) => (counts[l.id] === "" ? null : Number(counts[l.id]) - l.currentQty);
  const variances = counted.filter((l) => variance(l) !== 0);

  const visible = lines.filter((l) => {
    if (show === "uncounted" && counts[l.id] !== "") return false;
    if (show === "variance" && !(counts[l.id] !== "" && variance(l) !== 0)) return false;
    if (!filter.trim()) return true;
    const t = filter.trim().toLowerCase();
    return [l.product, l.variant, l.sku, l.barcode, l.color, l.size].some((v) => v?.toLowerCase().includes(t));
  });

  function onScan(e: React.FormEvent) {
    e.preventDefault();
    const code = scan.trim();
    if (!code) return;
    const hit = lines.find((l) => l.barcode === code) ?? lines.find((l) => l.sku?.toLowerCase() === code.toLowerCase());
    if (hit) {
      setCounts((c) => ({ ...c, [hit.id]: String((Number(c[hit.id]) || 0) + 1) }));
      setLastScan({ text: `+1 ${hit.product}${hit.variant !== "Default Title" ? ` — ${hit.variant}` : ""} (now ${(Number(counts[hit.id]) || 0) + 1})`, ok: true });
    } else setLastScan({ text: `No line with barcode or SKU "${code}" on this count sheet`, ok: false });
    setScan("");
    scanRef.current?.focus();
  }

  async function save(): Promise<boolean> {
    if (invalid.length) {
      setMessage({ text: "Counts must be whole numbers of 0 or more.", ok: false });
      return false;
    }
    if (!changed.length) return true;
    const res = await api<{ message?: string }>(`/api/inventory/stocktakes/${id}`, { method: "PUT", body: { counts: changed.map((l) => ({ lineId: l.id, countedQty: counts[l.id] === "" ? null : Number(counts[l.id]) })) } });
    setMessage({ text: res.message ?? "Saved.", ok: true });
    return true;
  }

  async function run(post: boolean) {
    setBusy(true);
    setMessage(null);
    try {
      if (!(await save())) return;
      if (post) {
        if (!window.confirm(`Post this stocktake? ${variances.length} variant${variances.length === 1 ? "" : "s"} will be adjusted to the counted quantity; ${lines.length - counted.length} uncounted line${lines.length - counted.length === 1 ? " stays" : "s stay"} unchanged.`)) return;
        const res = await api<{ message?: string }>(`/api/inventory/stocktakes/${id}`, { body: { action: "post" } });
        setMessage({ text: res.message ?? "Posted.", ok: true });
      }
      router.refresh();
    } catch (err) {
      setMessage({ text: (err as Error).message, ok: false });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <form onSubmit={onScan} className="relative">
          <ScanLine size={16} className="pointer-events-none absolute left-4 top-1/2 -translate-y-1/2 text-ink" aria-hidden />
          <Input ref={scanRef} className="w-64 pl-10" value={scan} onChange={(e) => setScan(e.target.value)} placeholder="Scan barcode or type SKU + Enter" aria-label="Scan barcode or SKU" />
        </form>
        <Input className="!w-56" value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter product, colour, size" aria-label="Filter lines" />
        <Select className="!w-auto" value={show} onChange={(e) => setShow(e.target.value as Show)} aria-label="Show">
          <option value="all">All lines ({lines.length})</option>
          <option value="uncounted">Not counted ({lines.length - counted.length})</option>
          <option value="variance">Variances ({variances.length})</option>
        </Select>
        <label className="ml-1 inline-flex items-center gap-2 text-[12.5px] text-graphite">
          <input type="checkbox" checked={blind} onChange={(e) => setBlind(e.target.checked)} /> Blind count (hide system quantities)
        </label>
      </div>
      {lastScan && <p className={lastScan.ok ? "text-[12.5px] text-positive" : "text-[12.5px] text-negative"}>{lastScan.text}</p>}

      <div className="max-h-[70vh] overflow-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead className="sticky top-0 z-10 bg-paper">
            <tr>
              <th>Product</th>
              <th>Colour</th>
              <th>Size</th>
              {!blind && <th className="text-right">System</th>}
              <th className="text-right" style={{ width: 120 }}>
                Counted
              </th>
              {!blind && <th className="text-right">Change</th>}
            </tr>
          </thead>
          <tbody>
            {visible.slice(0, 1000).map((l) => {
              const v = variance(l);
              return (
                <tr key={l.id}>
                  <td>
                    {l.product}
                    <div className="num text-[11.5px] text-mist">
                      {l.variant !== "Default Title" ? `${l.variant} · ` : ""}
                      {l.sku ?? "No SKU"}
                      {l.barcode ? ` · ${l.barcode}` : ""}
                    </div>
                  </td>
                  <td className="text-[12.5px]">{l.color ?? "—"}</td>
                  <td className="text-[12.5px]">{l.size ?? "—"}</td>
                  {!blind && (
                    <td className="num text-right">
                      {l.currentQty}
                      {l.currentQty !== l.systemQty && <div className="text-[11px] text-mist">was {l.systemQty} at start</div>}
                    </td>
                  )}
                  <td>
                    <Input
                      type="number"
                      min={0}
                      step={1}
                      inputMode="numeric"
                      className="px-3 text-right"
                      value={counts[l.id] ?? ""}
                      onChange={(e) => setCounts((c) => ({ ...c, [l.id]: e.target.value }))}
                      aria-label={`Counted quantity for ${l.product} ${l.variant}`}
                      aria-invalid={invalid.includes(l)}
                    />
                  </td>
                  {!blind && <td className={v == null || v === 0 ? "num text-right text-mist" : v > 0 ? "num text-right font-semibold text-positive" : "num text-right font-semibold text-negative"}>{v == null ? "—" : v > 0 ? `+${v}` : v}</td>}
                </tr>
              );
            })}
          </tbody>
        </table>
        {visible.length > 1000 && <p className="px-3 py-2 text-[12px] text-mist">Showing 1,000 of {visible.length} lines. Use the filter to narrow the sheet.</p>}
        {visible.length === 0 && <p className="px-3 py-4 text-center text-[12.5px] text-mist">No lines match.</p>}
      </div>

      <div className="flex flex-wrap items-center gap-3">
        <Button variant="secondary" onClick={() => run(false)} disabled={busy || changed.length === 0}>
          {busy ? "Saving…" : `Save counts${changed.length ? ` (${changed.length})` : ""}`}
        </Button>
        {canPost && (
          <Button variant="primary" onClick={() => run(true)} disabled={busy || counted.length === 0}>
            Save &amp; post
          </Button>
        )}
        <span className="text-[12.5px] text-graphite">
          {counted.length} of {lines.length} counted{!blind && ` · ${variances.length} with a difference`}
        </span>
        {message && (
          <span role="status" className={message.ok ? "text-[12.5px] text-positive" : "text-[12.5px] text-negative"}>
            {message.text}
          </span>
        )}
      </div>
    </div>
  );
}
