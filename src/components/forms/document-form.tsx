"use client";

import { Plus, Trash2 } from "lucide-react";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";
import { cn } from "@/lib/cn";
import { toPayload, type FieldDef } from "./entity-form";

export type VariantOption = { id: string; label: string; sku: string | null; cost: number | null; price: number; onHand: number };

/** Typeahead over /api/variants/search (title, SKU, barcode, colour, size). */
export function VariantPicker({ value, label, onPick, warehouseId }: { value: string; label?: string; onPick: (v: VariantOption) => void; warehouseId?: string }) {
  const [q, setQ] = useState(label ?? "");
  const [open, setOpen] = useState(false);
  const [results, setResults] = useState<VariantOption[]>([]);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  useEffect(() => setQ(label ?? ""), [label]);

  function search(text: string) {
    setQ(text);
    clearTimeout(timer.current);
    if (text.trim().length < 2) {
      setResults([]);
      return;
    }
    timer.current = setTimeout(async () => {
      const qs = new URLSearchParams({ q: text });
      if (warehouseId) qs.set("warehouseId", warehouseId);
      const res = await api<{ variants: VariantOption[] }>(`/api/variants/search?${qs}`).catch(() => ({ variants: [] }));
      setResults(res.variants);
      setOpen(true);
    }, 200);
  }

  return (
    <div className="relative">
      <Input value={q} onChange={(e) => search(e.target.value)} onFocus={() => results.length && setOpen(true)} onBlur={() => setTimeout(() => setOpen(false), 150)} placeholder="Search product, SKU, colour, size…" aria-invalid={!value && q.length > 0} />
      {open && results.length > 0 && (
        <ul className="absolute z-30 mt-2 max-h-64 w-full min-w-[320px] overflow-auto rounded-[18px] bg-white p-1.5 shadow-[0_20px_50px_-12px_rgb(22_22_29/0.25)]">
          {results.map((r) => (
            <li key={r.id}>
              <button
                type="button"
                className="flex w-full items-center justify-between gap-3 rounded-[12px] px-3 py-2 text-left text-[12.5px] hover:bg-fog"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onPick(r);
                  setQ(r.label);
                  setOpen(false);
                }}
              >
                <span className="min-w-0 truncate">{r.label}</span>
                <span className="num shrink-0 text-[11px] text-mist">
                  {r.sku ?? "no SKU"} · {r.onHand} on hand
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export type ColumnDef = {
  name: string;
  label: string;
  type: "variant" | "number" | "money" | "text" | "select";
  options?: { value: string; label: string }[];
  width?: string;
  /** For variant columns: fill these sibling columns from the picked variant. */
  fill?: Record<string, "cost" | "price" | "label">;
  required?: boolean;
};

type Line = Record<string, unknown> & { _key: string; _label?: string };
let keySeq = 0;
const newLine = (columns: ColumnDef[], init: Record<string, unknown> = {}): Line => {
  const l: Line = { _key: `l${++keySeq}` };
  for (const c of columns) l[c.name] = init[c.name] ?? (c.type === "select" ? (c.options?.[0]?.value ?? "") : "");
  if (init._label) l._label = String(init._label);
  return l;
};

/** Header fields + editable line items, posted as { ...header, lines: [...] }. */
export function DocumentForm({
  url,
  method = "POST",
  fields,
  columns,
  initial = {},
  initialLines = [],
  submitLabel = "Save",
  redirectTemplate,
  warehouseField,
  totals,
  linked = [],
  extra,
}: {
  url: string;
  method?: "POST" | "PATCH" | "PUT";
  fields: FieldDef[];
  columns: ColumnDef[];
  initial?: Record<string, unknown>;
  initialLines?: Record<string, unknown>[];
  submitLabel?: string;
  redirectTemplate?: string;
  /** Header field holding a warehouse id; the variant picker shows on-hand for that warehouse. */
  warehouseField?: string;
  /** Show a running total of qty × this money column (plus an optional tax column), in the currency held by `currencyField`. */
  totals?: { qty: string; amount: string; tax?: string; currencyField?: string };
  /** When header `field` changes to a key of `values`, set the other header fields listed there (e.g. supplier → currency). */
  linked?: { field: string; values: Record<string, Record<string, string>> }[];
  /** Fixed values sent with the form (ids the user does not edit). */
  extra?: Record<string, unknown>;
}) {
  const router = useRouter();
  const [header, setHeader] = useState<Record<string, unknown>>(() => Object.fromEntries(fields.map((f) => [f.name, initial[f.name] ?? (f.type === "checkbox" ? false : "")])));
  const [lines, setLines] = useState<Line[]>(() => (initialLines.length ? initialLines.map((l) => newLine(columns, l)) : [newLine(columns)]));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const setCell = (key: string, name: string, value: unknown) => setLines((ls) => ls.map((l) => (l._key === key ? { ...l, [name]: value } : l)));
  const setField = (name: string, value: unknown) =>
    setHeader((h) => {
      const next = { ...h, [name]: value };
      for (const link of linked) if (link.field === name && link.values[String(value)]) Object.assign(next, link.values[String(value)]);
      return next;
    });

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    try {
      const payloadLines = lines
        .filter((l) => columns.some((c) => c.type === "variant" ? l[c.name] : l[c.name] !== "" && l[c.name] != null))
        .map((l) =>
          Object.fromEntries(
            columns.map((c) => [c.name, c.type === "number" || c.type === "money" ? (l[c.name] === "" ? null : Number(l[c.name])) : l[c.name] === "" ? null : l[c.name]]),
          ),
        );
      const res = await api<{ id?: string; pending?: boolean; redirect?: string }>(url, { method, body: { ...toPayload(fields, header), ...extra, lines: payloadLines } });
      if (res?.pending && res.redirect) router.push(res.redirect);
      else if (redirectTemplate) router.push(redirectTemplate.replace("{id}", String(res?.id ?? "")));
      router.refresh();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const total = totals ? lines.reduce((a, l) => a + (Number(l[totals.qty]) || 0) * (Number(l[totals.amount]) || 0) + (totals.tax ? Number(l[totals.tax]) || 0 : 0), 0) : 0;
  const totalCurrency = (totals?.currencyField && String(header[totals.currencyField] ?? "")) || "MYR";

  return (
    <form onSubmit={onSubmit} className="space-y-6">
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {fields.map((f) => (
          <div key={f.name} className={cn(f.span === 2 && "sm:col-span-2")}>
            <Field label={`${f.label}${f.required ? " *" : ""}`} hint={f.hint} error={errors[f.name]}>
              {f.type === "select" ? (
                <Select value={String(header[f.name] ?? "")} onChange={(e) => setField(f.name, e.target.value)} required={f.required}>
                  {f.required ? (
                    <option value="" disabled>
                      Choose…
                    </option>
                  ) : (
                    <option value="">—</option>
                  )}
                  {f.options?.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </Select>
              ) : f.type === "textarea" ? (
                <Textarea rows={f.rows ?? 2} value={String(header[f.name] ?? "")} onChange={(e) => setField(f.name, e.target.value)} required={f.required} placeholder={f.placeholder} />
              ) : (
                <Input
                  type={f.type === "money" ? "number" : (f.type ?? "text")}
                  step={f.type === "money" ? "0.01" : f.step}
                  value={String(header[f.name] ?? "")}
                  onChange={(e) => setField(f.name, e.target.value)}
                  required={f.required}
                  placeholder={f.placeholder}
                />
              )}
            </Field>
          </div>
        ))}
      </div>

      <div className="overflow-x-auto rounded-[var(--radius-lg)] bg-paper px-2 py-1">
        <table className="jm-table">
          <thead>
            <tr>
              {columns.map((c) => (
                <th key={c.name} style={{ width: c.width }} className={c.type === "number" || c.type === "money" ? "text-right" : undefined}>
                  {c.label}
                </th>
              ))}
              <th className="w-10" aria-label="Remove" />
            </tr>
          </thead>
          <tbody>
            {lines.map((l, i) => (
              <tr key={l._key}>
                {columns.map((c) => (
                  <td key={c.name} className="align-top">
                    {c.type === "variant" ? (
                      <VariantPicker
                        value={String(l[c.name] ?? "")}
                        label={l._label}
                        warehouseId={warehouseField ? String(header[warehouseField] ?? "") || undefined : undefined}
                        onPick={(v) =>
                          setLines((ls) =>
                            ls.map((x) => {
                              if (x._key !== l._key) return x;
                              const next: Line = { ...x, [c.name]: v.id, _label: v.label };
                              for (const [col, src] of Object.entries(c.fill ?? {})) {
                                const val = src === "cost" ? v.cost : src === "price" ? v.price : v.label;
                                if (val != null && (x[col] === "" || x[col] == null)) next[col] = String(val);
                              }
                              return next;
                            }),
                          )
                        }
                      />
                    ) : c.type === "select" ? (
                      <Select value={String(l[c.name] ?? "")} onChange={(e) => setCell(l._key, c.name, e.target.value)}>
                        {c.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        type={c.type === "text" ? "text" : "number"}
                        step={c.type === "money" ? "0.0001" : "1"}
                        inputMode={c.type === "text" ? undefined : "decimal"}
                        className={c.type === "text" ? "px-3" : "px-3 text-right"}
                        value={String(l[c.name] ?? "")}
                        onChange={(e) => setCell(l._key, c.name, e.target.value)}
                      />
                    )}
                    {errors[`lines.${i}.${c.name}`] && <span className="mt-1 block text-[11px] text-negative">{errors[`lines.${i}.${c.name}`]}</span>}
                  </td>
                ))}
                <td className="align-top">
                  <button type="button" className="mt-2 text-mist hover:text-negative" onClick={() => setLines((ls) => (ls.length > 1 ? ls.filter((x) => x._key !== l._key) : ls))} aria-label="Remove line">
                    <Trash2 size={15} />
                  </button>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="flex items-center justify-between border-t border-line px-3 py-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => [...ls, newLine(columns)])}>
            <Plus size={14} /> Add line
          </Button>
          {totals && (
            <span className="num text-[12.5px] text-graphite">
              Total {totalCurrency === "MYR" ? "RM" : totalCurrency} {total.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}
            </span>
          )}
        </div>
      </div>

      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Saving…" : submitLabel}
      </Button>
    </form>
  );
}
