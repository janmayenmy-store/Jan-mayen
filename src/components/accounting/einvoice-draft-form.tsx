"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/client-api";

type Option = { value: string; label: string };
type Line = { index: number; description: string; classification: string; taxType: string; taxRatePct: number | null; exemptionReason: string; taxed: boolean };

/**
 * Fills in what the ERP cannot know on a draft e-Invoice. Amounts are not editable: they are what the books
 * hold, so a wrong amount is corrected at its source (the order, refund or supplier invoice) and prepared again.
 */
export function EinvoiceDraftForm({
  url,
  lines: initialLines,
  currency,
  exchangeRate,
  customsImportRef,
  paymentMode,
  showCustoms,
  classifications,
  taxTypes,
  paymentModes,
}: {
  url: string;
  lines: Line[];
  currency: string;
  exchangeRate: number | null;
  customsImportRef: string;
  paymentMode: string;
  showCustoms: boolean;
  classifications: Option[];
  taxTypes: Option[];
  paymentModes: Option[];
}) {
  const router = useRouter();
  const [lines, setLines] = useState(initialLines);
  const [rate, setRate] = useState(exchangeRate === null ? "" : String(exchangeRate));
  const [customs, setCustoms] = useState(customsImportRef);
  const [mode, setMode] = useState(paymentMode);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const changed = lines.filter((l, i) => {
        const o = initialLines[i];
        return l.classification !== o.classification || l.description !== o.description || l.taxType !== o.taxType || l.taxRatePct !== o.taxRatePct || l.exemptionReason !== o.exemptionReason;
      });
      const res = await api<{ message?: string }>(url, {
        method: "PATCH",
        body: {
          lines: changed.map((l) => ({ index: l.index, classification: l.classification, description: l.description, taxType: l.taxType, taxRatePct: l.taxRatePct, exemptionReason: l.exemptionReason })),
          ...(currency !== "MYR" ? { exchangeRate: rate === "" ? null : Number(rate) } : {}),
          ...(showCustoms ? { customsImportRef: customs } : {}),
          paymentMode: mode,
        },
      });
      setMessage(res?.message ?? "Saved.");
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-3">
        {currency !== "MYR" && (
          <Field label={`Exchange rate (MYR per 1 ${currency})`} hint="The rate used in the books for this document">
            <Input type="number" step="0.000001" min="0" value={rate} onChange={(e) => setRate(e.target.value)} />
          </Field>
        )}
        {showCustoms && (
          <Field label="Customs Form No. 1 / 9 reference" hint="For imported goods; separate several with commas">
            <Input value={customs} onChange={(e) => setCustoms(e.target.value)} maxLength={1000} />
          </Field>
        )}
        <Field label="Payment mode" hint="Optional">
          <Select value={mode} onChange={(e) => setMode(e.target.value)}>
            <option value="">Not stated</option>
            {paymentModes.map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div className="overflow-x-auto">
        <table className="jm-table w-full">
          <thead>
            <tr>
              <th>#</th>
              <th>Description</th>
              <th>Classification</th>
              <th>Tax type</th>
              <th className="r">Rate %</th>
              <th>Exemption reason</th>
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l.index}>
                <td className="num text-mist">{l.index + 1}</td>
                <td className="min-w-[220px]">
                  <Input value={l.description} maxLength={300} onChange={(e) => set(i, { description: e.target.value })} aria-label={`Line ${l.index + 1} description`} />
                </td>
                <td className="min-w-[200px]">
                  <Select value={l.classification} onChange={(e) => set(i, { classification: e.target.value })} aria-label={`Line ${l.index + 1} classification`}>
                    {classifications.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="min-w-[170px]">
                  <Select value={l.taxType} onChange={(e) => set(i, { taxType: e.target.value })} aria-label={`Line ${l.index + 1} tax type`}>
                    <option value="">Choose…</option>
                    {taxTypes.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </Select>
                </td>
                <td className="w-[90px]">
                  <Input
                    type="number"
                    step="0.01"
                    min="0"
                    max="100"
                    value={l.taxRatePct === null ? "" : String(l.taxRatePct)}
                    onChange={(e) => set(i, { taxRatePct: e.target.value === "" ? null : Number(e.target.value) })}
                    aria-label={`Line ${l.index + 1} tax rate`}
                  />
                </td>
                <td className="min-w-[180px]">
                  <Input value={l.exemptionReason} maxLength={300} disabled={l.taxType !== "E"} onChange={(e) => set(i, { exemptionReason: e.target.value })} aria-label={`Line ${l.index + 1} exemption reason`} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      {error && <p className="text-[12.5px] text-negative">{error}</p>}
      {message && <p className="text-[12.5px] text-positive">{message}</p>}
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Saving…" : "Save and check"}
      </Button>
    </form>
  );
}
