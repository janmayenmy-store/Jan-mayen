"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { api, fieldErrors } from "@/lib/client-api";
import { cn } from "@/lib/cn";

export type FieldDef = {
  name: string;
  label: string;
  type?: "text" | "email" | "number" | "money" | "date" | "textarea" | "select" | "multiselect" | "checkbox" | "password" | "tags" | "url";
  options?: { value: string; label: string }[];
  required?: boolean;
  hint?: string;
  placeholder?: string;
  span?: 1 | 2;
  min?: number;
  max?: number;
  step?: string;
  autoComplete?: string;
  /** Textarea height in lines. */
  rows?: number;
};

export type FormValues = Record<string, unknown>;

export function toPayload(fields: FieldDef[], raw: Record<string, unknown>): FormValues {
  const out: FormValues = {};
  for (const f of fields) {
    const v = raw[f.name];
    if (f.type === "checkbox") out[f.name] = Boolean(v);
    else if (f.type === "number" || f.type === "money") out[f.name] = v === "" || v == null ? null : Number(v);
    else if (f.type === "tags") out[f.name] = String(v ?? "").split(",").map((s) => s.trim()).filter(Boolean);
    else if (f.type === "multiselect") out[f.name] = Array.isArray(v) ? v : [];
    else out[f.name] = v === "" || v == null ? null : v;
  }
  return out;
}

/** Generic create/edit form posting JSON to an ERP API. Field-level validation messages come from the server. */
export function EntityForm({
  url,
  method = "POST",
  fields,
  initial = {},
  submitLabel = "Save",
  redirectTemplate,
  columns = 2,
  extra,
  onSaved,
  draft,
}: {
  url: string;
  method?: "POST" | "PATCH" | "PUT";
  fields: FieldDef[];
  initial?: FormValues;
  submitLabel?: string;
  /** e.g. "/suppliers/{id}" — {id} is replaced with the id returned by the API. */
  redirectTemplate?: string;
  columns?: 1 | 2;
  extra?: FormValues;
  onSaved?: (res: unknown) => void;
  /**
   * Adds "Save as draft": keeps the values as typed, without checks, at `url` (POST) or `url/{id}` (PUT), then goes to
   * `redirect`. Posting a form opened from a draft sends its id, so the draft is removed in the same step.
   */
  draft?: { url: string; id?: string | null; redirect: string };
}) {
  const router = useRouter();
  const start = () => {
    const v: Record<string, unknown> = {};
    for (const f of fields) {
      const iv = initial[f.name];
      v[f.name] =
        f.type === "checkbox" ? Boolean(iv) : f.type === "tags" ? (Array.isArray(iv) ? iv.join(", ") : (iv ?? "")) : f.type === "multiselect" ? (Array.isArray(iv) ? iv : []) : (iv ?? "");
    }
    return v;
  };
  const [values, setValues] = useState<Record<string, unknown>>(start);
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState<boolean | string>(false);
  const [busy, setBusy] = useState(false);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setErrors({});
    setError(null);
    setSaved(false);
    try {
      const res = await api<{ id?: string; message?: string; pending?: boolean; redirect?: string }>(url, {
        method,
        body: { ...toPayload(fields, values), ...extra, ...(draft?.id ? { draftId: draft.id } : {}) },
      });
      onSaved?.(res);
      // A posting held for approval goes to its approval request instead.
      if (res?.pending && res.redirect) router.push(res.redirect);
      else if (redirectTemplate) router.push(redirectTemplate.replace("{id}", String(res?.id ?? "")));
      else setSaved(res?.message ?? true);
      router.refresh();
    } catch (err) {
      setErrors(fieldErrors(err));
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function onSaveDraft() {
    if (!draft) return;
    setBusy(true);
    setErrors({});
    setError(null);
    setSaved(false);
    try {
      await api(draft.id ? `${draft.url}/${draft.id}` : draft.url, { method: draft.id ? "PUT" : "POST", body: toPayload(fields, values) });
      // The form may stay on screen (a form on a list page): clear it for the next entry.
      if (!draft.id) setValues(start());
      router.push(draft.redirect);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div className={cn("grid gap-4", columns === 2 && "sm:grid-cols-2")}>
        {fields.map((f) => (
          <div key={f.name} className={cn(f.span === 2 && columns === 2 && "sm:col-span-2")}>
            {f.type === "checkbox" ? (
              <label className="flex items-center gap-2 pt-5 text-[13px] text-ink">
                <input type="checkbox" checked={Boolean(values[f.name])} onChange={(e) => setValues((s) => ({ ...s, [f.name]: e.target.checked }))} className="h-4 w-4 accent-ink" />
                {f.label}
                {f.hint && <span className="text-[11px] text-mist">— {f.hint}</span>}
              </label>
            ) : (
              <Field label={`${f.label}${f.required ? " *" : ""}`} hint={f.hint} error={errors[f.name]}>
                {f.type === "textarea" ? (
                  <Textarea value={String(values[f.name] ?? "")} onChange={(e) => setValues((s) => ({ ...s, [f.name]: e.target.value }))} placeholder={f.placeholder} required={f.required} rows={f.rows} className={f.rows && f.rows > 8 ? "font-mono text-[12px]" : undefined} />
                ) : f.type === "multiselect" ? (
                  <div className="max-h-44 space-y-1 overflow-y-auto rounded-[12px] border border-line bg-white px-3 py-2">
                    {(f.options ?? []).length === 0 ? (
                      <p className="py-1 text-[12px] text-mist">{f.placeholder ?? "Nothing to choose from yet."}</p>
                    ) : (
                      f.options!.map((o) => {
                        const selected = (values[f.name] as string[]).includes(o.value);
                        return (
                          <label key={o.value} className="flex items-center gap-2 text-[12.5px] text-ink">
                            <input
                              type="checkbox"
                              className="h-3.5 w-3.5 accent-ink"
                              checked={selected}
                              onChange={(e) =>
                                setValues((s) => {
                                  const cur = (s[f.name] as string[]) ?? [];
                                  return { ...s, [f.name]: e.target.checked ? [...cur, o.value] : cur.filter((x) => x !== o.value) };
                                })
                              }
                            />
                            {o.label}
                          </label>
                        );
                      })
                    )}
                  </div>
                ) : f.type === "select" ? (
                  <Select value={String(values[f.name] ?? "")} onChange={(e) => setValues((s) => ({ ...s, [f.name]: e.target.value }))} required={f.required}>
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
                    onChange={(e) => setValues((s) => ({ ...s, [f.name]: e.target.value }))}
                    placeholder={f.placeholder ?? (f.type === "tags" ? "comma, separated" : undefined)}
                    required={f.required}
                    autoComplete={f.autoComplete ?? (f.type === "password" ? "new-password" : undefined)}
                  />
                )}
              </Field>
            )}
          </div>
        ))}
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      {saved && <p className="text-[12.5px] text-positive">{typeof saved === "string" ? saved : "Saved."}</p>}
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : submitLabel}
        </Button>
        {draft && (
          <Button type="button" variant="secondary" disabled={busy} onClick={onSaveDraft}>
            {draft.id ? "Update draft" : "Save as draft"}
          </Button>
        )}
      </div>
    </form>
  );
}
