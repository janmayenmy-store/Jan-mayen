"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { Button, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/client-api";

type Type = "daily" | "weekly" | "monthly" | "custom";
type Period = { start: string; end: string };

const LABEL: Record<Type, string> = { daily: "Daily (one day)", weekly: "Weekly (Monday to Sunday)", monthly: "Monthly (calendar month)", custom: "Custom period" };

/** Picks a report type and period, then downloads it straight away or saves it to the report history. */
export function ReportBuilder({
  defaults,
  canSave,
  canEmail,
  emailNote,
}: {
  defaults: Record<Exclude<Type, "custom">, Period>;
  canSave: boolean;
  canEmail: boolean;
  emailNote: string;
}) {
  const router = useRouter();
  const [type, setType] = useState<Type>("monthly");
  const [period, setPeriod] = useState<Period>(defaults.monthly);
  const [email, setEmail] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const valid = /^\d{4}-\d{2}-\d{2}$/.test(period.start) && /^\d{4}-\d{2}-\d{2}$/.test(period.end) && period.start <= period.end;
  const qs = useMemo(() => new URLSearchParams({ type, from: period.start, to: period.end }).toString(), [type, period]);

  function choose(t: Type) {
    setType(t);
    if (t !== "custom") setPeriod(defaults[t]);
  }

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ id: string }>("/api/reports/generate", { method: "POST", body: { type, from: period.start, to: period.end, email: canEmail && email } });
      router.push(`/reports/${res.id}`);
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Report">
          <Select value={type} onChange={(e) => choose(e.target.value as Type)}>
            {(Object.keys(LABEL) as Type[]).map((t) => (
              <option key={t} value={t}>
                {LABEL[t]}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="From">
          <Input type="date" value={period.start} onChange={(e) => setPeriod((p) => ({ ...p, start: e.target.value }))} />
        </Field>
        <Field label="To">
          <Input type="date" value={period.end} onChange={(e) => setPeriod((p) => ({ ...p, end: e.target.value }))} />
        </Field>
      </div>
      {!valid && <p className="text-[12px] text-negative">Choose a start date on or before the end date.</p>}
      <div className="flex flex-wrap items-center gap-2">
        {(["pdf", "xlsx", "csv"] as const).map((f) => (
          <a
            key={f}
            href={valid ? `/api/reports/download?${qs}&format=${f}` : undefined}
            aria-disabled={!valid}
            className={`inline-flex h-9 items-center gap-1.5 rounded-full border border-line bg-white px-4 text-[12.5px] font-medium text-ink hover:bg-fog ${valid ? "" : "pointer-events-none opacity-50"}`}
          >
            <Download size={13} aria-hidden /> {f === "pdf" ? "PDF" : f === "xlsx" ? "Excel" : "CSV"}
          </a>
        ))}
        {canSave && (
          <Button type="button" variant="primary" disabled={!valid || busy} onClick={save}>
            {busy ? "Generating…" : "Generate and save"}
          </Button>
        )}
      </div>
      {canSave && (
        <label className={`flex items-center gap-2 text-[12.5px] ${canEmail ? "text-ink" : "text-mist"}`}>
          <input type="checkbox" className="h-4 w-4 accent-ink" disabled={!canEmail} checked={email} onChange={(e) => setEmail(e.target.checked)} />
          Also email it to the report recipients <span className="text-[11.5px] text-mist">— {emailNote}</span>
        </label>
      )}
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <p className="text-[11.5px] text-mist">
        Downloads are built on the spot and not stored. A saved report keeps the figures as they were when generated; generating the same type and period again replaces it. CSV contains the first table
        (sales trend); Excel has every table.
      </p>
    </div>
  );
}
