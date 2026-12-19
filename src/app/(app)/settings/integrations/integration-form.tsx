"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

export type IntegrationField = { name: string; label: string; secret?: boolean; type?: "text" | "number" | "checkbox"; hint?: string; placeholder?: string; required?: boolean };

/**
 * Saves credentials to the server, which tests them against the provider before storing them encrypted.
 * Secrets are write-only: stored values are never sent back, and a blank secret keeps the stored one.
 */
export function IntegrationForm({ provider, fields, initial, configured }: { provider: string; fields: IntegrationField[]; initial: Record<string, unknown>; configured: boolean }) {
  const router = useRouter();
  const [values, setValues] = useState<Record<string, unknown>>(() => Object.fromEntries(fields.map((f) => [f.name, f.secret ? "" : (initial[f.name] ?? (f.type === "checkbox" ? false : ""))])));
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ ok: boolean; text: string } | null>(null);

  async function save(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setResult(null);
    try {
      const body = Object.fromEntries(Object.entries(values).map(([k, v]) => [k, v === "" ? null : fields.find((f) => f.name === k)?.type === "number" ? Number(v) : v]));
      const res = await api<{ message: string }>(`/api/integrations/${provider}`, { method: "PUT", body });
      setResult({ ok: true, text: res.message });
      setValues((v) => Object.fromEntries(Object.entries(v).map(([k, x]) => [k, fields.find((f) => f.name === k)?.secret ? "" : x])));
      router.refresh();
    } catch (err) {
      setResult({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  async function disconnect() {
    if (!confirm("Disconnect this integration? Data already imported stays in the ERP.")) return;
    setBusy(true);
    try {
      const res = await api<{ message: string }>(`/api/integrations/${provider}`, { method: "DELETE" });
      setResult({ ok: true, text: res.message });
      router.refresh();
    } catch (err) {
      setResult({ ok: false, text: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={save} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        {fields.map((f) =>
          f.type === "checkbox" ? (
            <label key={f.name} className="flex items-center gap-2 pt-5 text-[13px]">
              <input type="checkbox" className="h-4 w-4 accent-ink" checked={Boolean(values[f.name])} onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.checked }))} />
              {f.label}
            </label>
          ) : (
            <Field key={f.name} label={`${f.label}${f.required ? " *" : ""}`} hint={f.hint}>
              <Input
                type={f.secret ? "password" : f.type === "number" ? "number" : "text"}
                autoComplete={f.secret ? "new-password" : "off"}
                value={String(values[f.name] ?? "")}
                placeholder={f.secret && configured ? "Stored — leave blank to keep" : f.placeholder}
                onChange={(e) => setValues((v) => ({ ...v, [f.name]: e.target.value }))}
                spellCheck={false}
              />
            </Field>
          ),
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Testing…" : configured ? "Test and save changes" : "Test and connect"}
        </Button>
        {configured && (
          <Button type="button" variant="ghost" onClick={disconnect} disabled={busy}>
            Disconnect
          </Button>
        )}
        {result && (
          <span role="status" className={result.ok ? "text-[12.5px] text-positive" : "text-[12.5px] text-negative"}>
            {result.text}
          </span>
        )}
      </div>
    </form>
  );
}
