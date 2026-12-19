"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";
import { cn } from "@/lib/cn";
import { toPayload, type FieldDef, type FormValues } from "./entity-form";

export type FormSection = { title: string; description?: string; fields: FieldDef[] };

/** Nests "a.b" keys into objects: { "pii.taxNo": "x" } → { pii: { taxNo: "x" } }. */
function nest(flat: FormValues): FormValues {
  const out: FormValues = {};
  for (const [k, v] of Object.entries(flat)) {
    const parts = k.split(".");
    let cur = out as Record<string, unknown>;
    parts.slice(0, -1).forEach((p) => {
      cur[p] = (cur[p] as Record<string, unknown>) ?? {};
      cur = cur[p] as Record<string, unknown>;
    });
    cur[parts[parts.length - 1]] = v;
  }
  return out;
}

/** A long form split into titled sections, posting JSON. Field names with dots become nested objects. */
export function SectionedForm({
  url,
  method = "POST",
  sections,
  initial = {},
  submitLabel = "Save",
  redirectTemplate,
  readOnly = false,
  extra,
}: {
  url: string;
  method?: "POST" | "PATCH" | "PUT";
  sections: FormSection[];
  initial?: FormValues;
  submitLabel?: string;
  redirectTemplate?: string;
  readOnly?: boolean;
  extra?: FormValues;
}) {
  const router = useRouter();
  const fields = sections.flatMap((s) => s.fields);
  const [values, setValues] = useState<Record<string, unknown>>(() => {
    const v: Record<string, unknown> = {};
    for (const f of fields) {
      const iv = initial[f.name];
      v[f.name] = f.type === "checkbox" ? Boolean(iv) : f.type === "tags" ? (Array.isArray(iv) ? iv.join(", ") : (iv ?? "")) : (iv ?? "");
    }
    return v;
  });
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const set = (name: string, v: unknown) => setValues((s) => ({ ...s, [name]: v }));

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    setSaved(null);
    try {
      const res = await api<{ id?: string; message?: string }>(url, { method, body: { ...nest(toPayload(fields, values)), ...extra } });
      if (redirectTemplate) router.push(redirectTemplate.replace("{id}", String(res?.id ?? "")));
      else setSaved(res?.message ?? "Saved.");
      router.refresh();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-8">
      {sections.map((s) => (
        <fieldset key={s.title} disabled={readOnly} className="grid gap-x-8 gap-y-4 lg:grid-cols-[220px_1fr]">
          <div>
            <legend className="text-[15px] font-semibold text-ink">{s.title}</legend>
            {s.description && <p className="mt-1 text-[12.5px] leading-relaxed text-mist">{s.description}</p>}
          </div>
          <div className="grid gap-4 sm:grid-cols-2">
            {s.fields.map((f) => (
              <div key={f.name} className={cn(f.span === 2 && "sm:col-span-2")}>
                {f.type === "checkbox" ? (
                  <label className="flex items-start gap-2 pt-2 text-[13px] text-ink">
                    <input type="checkbox" checked={Boolean(values[f.name])} onChange={(e) => set(f.name, e.target.checked)} className="mt-0.5 h-4 w-4 accent-ink" />
                    <span>
                      {f.label}
                      {f.hint && <span className="block text-[11.5px] text-mist">{f.hint}</span>}
                    </span>
                  </label>
                ) : (
                  <Field label={`${f.label}${f.required ? " *" : ""}`} hint={f.hint} error={errors[f.name]}>
                    {f.type === "textarea" ? (
                      <Textarea value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} placeholder={f.placeholder} required={f.required} />
                    ) : f.type === "select" ? (
                      <Select value={String(values[f.name] ?? "")} onChange={(e) => set(f.name, e.target.value)} required={f.required}>
                        {(!f.required || !values[f.name]) && (
                          <option value="" disabled={f.required}>
                            {f.required ? "Choose…" : "—"}
                          </option>
                        )}
                        {f.options?.map((o) => (
                          <option key={o.value} value={o.value}>
                            {o.label}
                          </option>
                        ))}
                      </Select>
                    ) : (
                      <Input
                        type={f.type === "money" ? "number" : f.type === "tags" ? "text" : (f.type ?? "text")}
                        step={f.type === "money" ? "0.01" : f.step}
                        min={f.min}
                        max={f.max}
                        inputMode={f.type === "money" || f.type === "number" ? "decimal" : undefined}
                        value={String(values[f.name] ?? "")}
                        onChange={(e) => set(f.name, e.target.value)}
                        placeholder={f.placeholder}
                        required={f.required}
                        autoComplete={f.autoComplete ?? "off"}
                      />
                    )}
                  </Field>
                )}
              </div>
            ))}
          </div>
        </fieldset>
      ))}
      {!readOnly && (
        <div className="flex items-center gap-3 border-t border-line pt-5">
          <Button type="submit" variant="primary" disabled={busy}>
            {busy ? "Saving…" : submitLabel}
          </Button>
          {error && (
            <p role="alert" className="text-[12.5px] text-negative">
              {error}
            </p>
          )}
          {saved && <p className="text-[12.5px] text-positive">{saved}</p>}
        </div>
      )}
    </form>
  );
}
