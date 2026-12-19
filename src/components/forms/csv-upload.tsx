"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button } from "@/components/ui";
import { api } from "@/lib/client-api";

type Result = { message?: string; skipped?: { row: number; error: string }[] };

/** Reads a CSV file in the browser and posts its text to an import API, then shows the server's summary. */
export function CsvUpload({
  url,
  field = "text",
  extra,
  submitLabel = "Import file",
  maxBytes = 5_000_000,
}: {
  url: string;
  field?: string;
  extra?: Record<string, unknown>;
  submitLabel?: string;
  maxBytes?: number;
}) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);

  async function upload() {
    if (!file) return;
    setError(null);
    setResult(null);
    if (file.size > maxBytes) {
      setError(`The file is larger than ${Math.round(maxBytes / 1_000_000)} MB`);
      return;
    }
    setBusy(true);
    try {
      const text = await file.text();
      const res = await api<Result>(url, { method: "POST", body: { ...extra, [field]: text } });
      setResult(res);
      setFile(null);
      if (input.current) input.current.value = "";
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <input
          ref={input}
          type="file"
          accept=".csv,text/csv"
          onChange={(e) => setFile(e.target.files?.[0] ?? null)}
          className="block text-[12.5px] text-graphite file:mr-3 file:rounded-full file:border-0 file:bg-fog file:px-3.5 file:py-1.5 file:text-[12.5px] file:font-medium file:text-ink hover:file:bg-line"
        />
        <Button type="button" variant="primary" size="sm" disabled={!file || busy} onClick={upload}>
          {busy ? "Importing…" : submitLabel}
        </Button>
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      {result?.message && <p className="text-[12.5px] text-positive">{result.message}</p>}
      {result?.skipped && result.skipped.length > 0 && (
        <ul className="max-h-32 overflow-y-auto rounded-[10px] bg-fog px-3 py-2 text-[11.5px] text-graphite">
          {result.skipped.slice(0, 50).map((s) => (
            <li key={s.row}>
              Row {s.row}: {s.error}
            </li>
          ))}
          {result.skipped.length > 50 && <li>… and {result.skipped.length - 50} more</li>}
        </ul>
      )}
    </div>
  );
}
