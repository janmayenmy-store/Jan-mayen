"use client";

import Papa from "papaparse";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { Button, Field, Input, Select } from "@/components/ui";
import { api } from "@/lib/client-api";

type Mapping = { date: string; description: string; reference: string; amount: string; moneyIn: string; moneyOut: string; balance: string; dateFormat: string };
type Preview = { preview: { txnDate: string; description: string; reference: string | null; amount: number; balance: number | null }[]; rows: number; errors: { row: number; error: string }[]; errorCount: number; moneyIn: number; moneyOut: number };

const FORMATS = ["DD/MM/YYYY", "YYYY-MM-DD", "DD-MM-YYYY", "DD MMM YYYY", "MM/DD/YYYY"];
const rm = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

/** Guesses columns from common Malaysian bank export headings; the user confirms before anything is stored. */
function guess(headers: string[]): Partial<Mapping> {
  const find = (...res: RegExp[]) => headers.find((h) => res.some((r) => r.test(h))) ?? "";
  const moneyIn = find(/^credit/i, /deposit/i, /money in/i, /^in$/i);
  const moneyOut = find(/^debit/i, /withdraw/i, /money out/i, /^out$/i);
  const amount = moneyIn || moneyOut ? "" : find(/amount/i, /^value$/i);
  return {
    date: find(/date/i),
    description: find(/desc/i, /particular/i, /detail/i, /narrat/i, /transaction/i),
    reference: find(/ref/i, /cheque/i),
    amount,
    moneyIn,
    moneyOut,
    balance: find(/balance/i),
  };
}

function guessFormat(sample: string): string {
  const s = sample.trim();
  if (/^\d{4}-\d{2}-\d{2}/.test(s)) return "YYYY-MM-DD";
  if (/^\d{1,2}-\d{1,2}-\d{4}$/.test(s)) return "DD-MM-YYYY";
  if (/^\d{1,2}[\s-][A-Za-z]{3}/.test(s)) return "DD MMM YYYY";
  return "DD/MM/YYYY";
}

export function BankImport({ bankAccountId }: { bankAccountId: string }) {
  const router = useRouter();
  const [text, setText] = useState("");
  const [fileName, setFileName] = useState("");
  const [headers, setHeaders] = useState<string[]>([]);
  const [m, setM] = useState<Mapping>({ date: "", description: "", reference: "", amount: "", moneyIn: "", moneyOut: "", balance: "", dateFormat: "DD/MM/YYYY" });
  const [preview, setPreview] = useState<Preview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function onFile(file: File | undefined) {
    setPreview(null);
    setError(null);
    setMessage(null);
    if (!file) return;
    if (file.size > 5_000_000) return setError("The file is larger than 5 MB; export a shorter period.");
    const t = await file.text();
    const parsed = Papa.parse<Record<string, string>>(t.replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy", preview: 5, transformHeader: (h) => h.trim() });
    const hs = (parsed.meta.fields ?? []).filter(Boolean);
    if (!hs.length) return setError("No column headings found. The first row of the CSV must name the columns.");
    const g = guess(hs);
    setText(t);
    setFileName(file.name);
    setHeaders(hs);
    setM((cur) => ({ ...cur, ...g, dateFormat: g.date && parsed.data[0]?.[g.date] ? guessFormat(parsed.data[0][g.date]) : cur.dateFormat }));
  }

  const mapping = () => ({
    date: m.date,
    description: m.description,
    reference: m.reference || null,
    amount: m.amount || null,
    moneyIn: m.amount ? null : m.moneyIn || null,
    moneyOut: m.amount ? null : m.moneyOut || null,
    balance: m.balance || null,
    dateFormat: m.dateFormat,
  });

  async function run(dryRun: boolean) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api<Preview & { message?: string }>(`/api/accounting/bank-accounts/${bankAccountId}/import`, { body: { text, mapping: mapping(), dryRun } });
      if (dryRun) setPreview(res);
      else {
        setMessage(res.message ?? "Imported.");
        setPreview(null);
        setText("");
        setHeaders([]);
        setFileName("");
        router.refresh();
      }
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const col = (name: keyof Mapping, label: string, optional = true) => (
    <Field label={label}>
      <Select value={m[name]} onChange={(e) => (setM({ ...m, [name]: e.target.value }), setPreview(null))}>
        <option value="">{optional ? "Not in file" : "Choose…"}</option>
        {headers.map((h) => (
          <option key={h} value={h}>
            {h}
          </option>
        ))}
      </Select>
    </Field>
  );

  return (
    <div className="space-y-4">
      <Field label="Statement CSV" hint="Export transactions from online banking as CSV. Lines already imported are skipped, so overlapping periods are safe.">
        <Input type="file" accept=".csv,text/csv" onChange={(e) => onFile(e.target.files?.[0])} />
      </Field>
      {headers.length > 0 && (
        <>
          <p className="text-[12.5px] text-graphite">
            {fileName}: {headers.length} columns. Check the mapping, then preview.
          </p>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            {col("date", "Date *", false)}
            <Field label="Date format">
              <Select value={m.dateFormat} onChange={(e) => (setM({ ...m, dateFormat: e.target.value }), setPreview(null))}>
                {FORMATS.map((f) => (
                  <option key={f} value={f}>
                    {f}
                  </option>
                ))}
              </Select>
            </Field>
            {col("description", "Description *", false)}
            {col("reference", "Reference")}
            {col("amount", "Signed amount (+ in, − out)")}
            {col("moneyIn", "Money in / credit")}
            {col("moneyOut", "Money out / debit")}
            {col("balance", "Running balance")}
          </div>
          <div className="flex flex-wrap gap-2">
            <Button type="button" onClick={() => run(true)} disabled={busy || !m.date || !m.description || !(m.amount || m.moneyIn || m.moneyOut)}>
              Preview
            </Button>
            {preview && preview.rows > 0 && (
              <Button type="button" variant="primary" onClick={() => run(false)} disabled={busy}>
                Import {preview.rows} lines
              </Button>
            )}
          </div>
        </>
      )}
      {preview && (
        <div className="rounded-[var(--radius-lg)] bg-paper p-4 text-[12.5px]">
          <p>
            <span className="font-semibold">{preview.rows} lines</span> read · money in {rm(preview.moneyIn)} · money out {rm(Math.abs(preview.moneyOut))}
            {preview.errorCount > 0 && <span className="text-caution"> · {preview.errorCount} rows skipped</span>}
          </p>
          {preview.errors.length > 0 && (
            <ul className="mt-2 list-disc pl-5 text-caution">
              {preview.errors.map((e) => (
                <li key={e.row}>
                  Row {e.row}: {e.error}
                </li>
              ))}
            </ul>
          )}
          {preview.preview.length > 0 && (
            <table className="jm-table mt-3">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Description</th>
                  <th className="text-right">Amount</th>
                  <th className="text-right">Balance</th>
                </tr>
              </thead>
              <tbody>
                {preview.preview.map((l, i) => (
                  <tr key={i}>
                    <td className="num whitespace-nowrap">{l.txnDate}</td>
                    <td>{l.description}</td>
                    <td className={`num text-right ${l.amount < 0 ? "text-negative" : ""}`}>{rm(l.amount)}</td>
                    <td className="num text-right">{l.balance === null ? "—" : rm(l.balance)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </div>
      )}
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      {message && <p className="text-[12.5px] text-positive">{message}</p>}
    </div>
  );
}
