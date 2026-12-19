"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Button, Field, Input, Notice, Select } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";

type Charge = { key: number; chargeType: string; description: string; amount: string; allocationMethod: string; supplierId: string };

const CHARGE_TYPES = [
  { value: "shipping", label: "Freight / shipping" },
  { value: "import_duty", label: "Import duty" },
  { value: "customs_clearance", label: "Customs clearance / forwarding" },
  { value: "insurance", label: "Insurance" },
  { value: "packaging", label: "Packaging" },
  { value: "other", label: "Other" },
];
const METHODS = [
  { value: "value", label: "By value" },
  { value: "quantity", label: "By quantity" },
  { value: "weight", label: "By weight" },
];
let seq = 0;

/** Records a goods receipt (draft) against an open purchase order, with optional landed charges. */
export function ReceiveForm({
  purchaseOrderId,
  lines,
  warehouses,
  suppliers,
  today,
  stockMode,
}: {
  purchaseOrderId: string;
  lines: { id: string; label: string; sku: string | null; remaining: number }[];
  warehouses: { value: string; label: string; type: string; isDefault: boolean }[];
  /** The order's supplier first, then the others (forwarders, couriers). */
  suppliers: { value: string; label: string }[];
  today: string;
  stockMode: "mirror" | "push";
}) {
  const router = useRouter();
  const [warehouseId, setWarehouseId] = useState(warehouses.find((w) => w.isDefault && w.type !== "shopify_location")?.value ?? warehouses[0]?.value ?? "");
  const [receivedDate, setReceivedDate] = useState(today);
  const [note, setNote] = useState("");
  const [qty, setQty] = useState<Record<string, string>>(() => Object.fromEntries(lines.map((l) => [l.id, String(l.remaining)])));
  const [charges, setCharges] = useState<Charge[]>([]);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const wh = warehouses.find((w) => w.value === warehouseId);
  const mirrored = wh?.type === "shopify_location" && stockMode !== "push";
  const units = useMemo(() => Object.values(qty).reduce((a, v) => a + (Number(v) || 0), 0), [qty]);
  const over = lines.filter((l) => (Number(qty[l.id]) || 0) > l.remaining);
  const setCharge = (key: number, patch: Partial<Charge>) => setCharges((cs) => cs.map((c) => (c.key === key ? { ...c, ...patch } : c)));

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const res = await api<{ id: string; redirect?: string }>("/api/purchasing/receipts", {
        body: {
          purchaseOrderId,
          warehouseId,
          receivedDate,
          note: note.trim() || null,
          lines: lines.map((l) => ({ purchaseOrderLineId: l.id, quantity: Number(qty[l.id]) || 0 })).filter((l) => l.quantity > 0),
          charges: charges.filter((c) => c.amount !== "").map((c) => ({ chargeType: c.chargeType, description: c.description.trim() || null, amount: Number(c.amount), allocationMethod: c.allocationMethod, supplierId: c.supplierId || null })),
        },
      });
      router.push(res.redirect ?? `/purchasing/receipts/${res.id}`);
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Receive into *" error={errors.warehouseId}>
          <Select value={warehouseId} onChange={(e) => setWarehouseId(e.target.value)} required>
            {warehouses.map((w) => (
              <option key={w.value} value={w.value}>
                {w.label}
                {w.type === "shopify_location" ? " (Shopify location)" : ""}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="Date received *" error={errors.receivedDate}>
          <Input type="date" value={receivedDate} max={today} onChange={(e) => setReceivedDate(e.target.value)} required />
        </Field>
        <Field label="Note" hint="Delivery order no., condition, short shipment…">
          <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={1000} />
        </Field>
      </div>
      {mirrored && (
        <Notice tone="caution" title="This location mirrors Shopify">
          Stock here is read from Shopify, so the ERP will not change its quantities. You can save this receipt and post it as cost only (then receive the units in Shopify admin), or pick an ERP warehouse instead.
        </Notice>
      )}

      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead>
            <tr>
              <th>Product</th>
              <th className="text-right">Outstanding</th>
              <th className="text-right" style={{ width: 130 }}>
                Received now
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
                <td className="num text-right">{l.remaining}</td>
                <td>
                  <Input
                    type="number"
                    min={0}
                    step={1}
                    inputMode="numeric"
                    className="text-right"
                    value={qty[l.id] ?? ""}
                    onChange={(e) => setQty((q) => ({ ...q, [l.id]: e.target.value }))}
                    aria-invalid={(Number(qty[l.id]) || 0) > l.remaining}
                    aria-label={`Received quantity for ${l.label}`}
                  />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex items-center justify-between border-t border-line px-3 py-2 text-[12.5px]">
          <span className="flex gap-2">
            <Button type="button" variant="ghost" size="sm" onClick={() => setQty(Object.fromEntries(lines.map((l) => [l.id, String(l.remaining)])))}>
              All outstanding
            </Button>
            <Button type="button" variant="ghost" size="sm" onClick={() => setQty(Object.fromEntries(lines.map((l) => [l.id, "0"])))}>
              Clear
            </Button>
          </span>
          <span className="num text-graphite">{units} units</span>
        </div>
      </div>
      {over.length > 0 && <p className="text-[12.5px] text-negative">More than outstanding on {over.map((l) => l.label).join(", ")}. Posting will be refused until the PO is amended.</p>}

      <div>
        <div className="mb-2 flex items-center justify-between">
          <div>
            <h3 className="text-[14px] font-semibold text-ink">Landed charges</h3>
            <p className="text-[12px] text-mist">Freight, duty and forwarding paid to bring these goods in. Added to unit cost when the receipt is posted.</p>
          </div>
          <Button type="button" variant="ghost" size="sm" onClick={() => setCharges((cs) => [...cs, { key: ++seq, chargeType: "shipping", description: "", amount: "", allocationMethod: "value", supplierId: "" }])}>
            <Plus size={14} /> Add charge
          </Button>
        </div>
        {charges.length > 0 && (
          <div className="space-y-3">
            {charges.map((c, i) => (
              <div key={c.key} className="grid items-start gap-3 rounded-[var(--radius-lg)] bg-paper p-3 sm:grid-cols-[1.2fr_1.4fr_0.8fr_0.9fr_1.2fr_auto]">
                <Select value={c.chargeType} onChange={(e) => setCharge(c.key, { chargeType: e.target.value })} aria-label="Charge type">
                  {CHARGE_TYPES.map((t) => (
                    <option key={t.value} value={t.value}>
                      {t.label}
                    </option>
                  ))}
                </Select>
                <Input value={c.description} onChange={(e) => setCharge(c.key, { description: e.target.value })} placeholder="Description (e.g. AWB no.)" aria-label="Description" />
                <div>
                  <Input type="number" step="0.01" min={0} className="text-right" value={c.amount} onChange={(e) => setCharge(c.key, { amount: e.target.value })} placeholder="RM" aria-label="Amount in RM" />
                  {errors[`charges.${i}.amount`] && <span className="mt-1 block text-[11px] text-negative">{errors[`charges.${i}.amount`]}</span>}
                </div>
                <Select value={c.allocationMethod} onChange={(e) => setCharge(c.key, { allocationMethod: e.target.value })} aria-label="Allocation">
                  {METHODS.map((m) => (
                    <option key={m.value} value={m.value}>
                      {m.label}
                    </option>
                  ))}
                </Select>
                <Select value={c.supplierId} onChange={(e) => setCharge(c.key, { supplierId: e.target.value })} aria-label="Charged by">
                  <option value="">Charged by: not set</option>
                  {suppliers.map((s) => (
                    <option key={s.value} value={s.value}>
                      {s.label}
                    </option>
                  ))}
                </Select>
                <button type="button" className="mt-2 text-mist hover:text-negative" onClick={() => setCharges((cs) => cs.filter((x) => x.key !== c.key))} aria-label="Remove charge">
                  <Trash2 size={15} />
                </button>
              </div>
            ))}
            <p className="text-[11.5px] text-mist">Amounts in RM. &ldquo;Charged by&rdquo; is who will invoice the charge; charges billed by this order&apos;s supplier are added to its invoice. By weight needs a weight on every variant received.</p>
          </div>
        )}
      </div>

      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy || units === 0 || !warehouseId}>
        {busy ? "Saving…" : "Save receipt (draft)"}
      </Button>
    </form>
  );
}
