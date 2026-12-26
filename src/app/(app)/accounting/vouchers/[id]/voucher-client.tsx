"use client";

import { useRouter } from "next/navigation";
import { useRef, useState } from "react";
import { Button, Field, Input } from "@/components/ui";
import { api } from "@/lib/client-api";

async function upload(voucherId: string, purpose: "support" | "proof", file: File) {
  if (file.size > 10 * 1024 * 1024) throw new Error(`${file.name} is larger than 10 MB`);
  const form = new FormData();
  form.append("purpose", purpose);
  form.append("file", file);
  const res = await fetch(`/api/vouchers/${voucherId}/attachments`, { method: "POST", body: form, credentials: "same-origin" });
  const data = await res.json().catch(() => null);
  if (!res.ok) throw new Error(data?.error ?? `Upload failed (${res.status})`);
}

/** Attach PDFs or photos (JPG, PNG) of the supporting documents, or of the bank's confirmation. */
export function AttachmentUpload({ voucherId, purpose, label }: { voucherId: string; purpose: "support" | "proof"; label: string }) {
  const router = useRouter();
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function onFiles(files: FileList | null) {
    if (!files?.length) return;
    setBusy(true);
    setError(null);
    try {
      for (const f of Array.from(files)) await upload(voucherId, purpose, f);
      router.refresh();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <div className="flex flex-col items-start gap-1">
      <input ref={input} type="file" accept="application/pdf,image/jpeg,image/png" multiple className="hidden" onChange={(e) => onFiles(e.target.files)} />
      <Button type="button" variant="secondary" size="sm" disabled={busy} onClick={() => input.current?.click()}>
        {busy ? "Uploading…" : label}
      </Button>
      <span className="text-[11px] text-mist">PDF, JPG or PNG, up to 10 MB each. A phone photo of a receipt is fine.</span>
      {error && (
        <span role="alert" className="text-[11.5px] text-negative">
          {error}
        </span>
      )}
    </div>
  );
}

/** After paying at the bank: the actual date, the bank's reference and, optionally, its confirmation. Posting happens here. */
export function MarkPaidForm({ voucherId, today, plannedDate, method }: { voucherId: string; today: string; plannedDate: string | null; method: string }) {
  const router = useRouter();
  const [paidDate, setPaidDate] = useState(plannedDate && plannedDate <= today ? plannedDate : today);
  const [ref, setRef] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      if (file) await upload(voucherId, "proof", file);
      await api(`/api/vouchers/${voucherId}`, { body: { action: "pay", paidDate, bankReference: ref.trim() || null } });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
      router.refresh();
    } finally {
      setBusy(false);
    }
  }
  return (
    <form onSubmit={submit} className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-3">
        <Field label="Date paid *">
          <Input type="date" value={paidDate} max={today} onChange={(e) => setPaidDate(e.target.value)} required />
        </Field>
        <Field label={method === "bank" ? "Bank reference *" : "Reference"} hint="As shown on the bank's confirmation">
          <Input value={ref} onChange={(e) => setRef(e.target.value)} maxLength={80} required={method === "bank"} />
        </Field>
        <Field label="Bank confirmation" hint="Optional: screenshot or PDF of the transfer">
          <Input type="file" accept="application/pdf,image/jpeg,image/png" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </Field>
      </div>
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" disabled={busy}>
        {busy ? "Posting…" : "Mark as paid and post"}
      </Button>
    </form>
  );
}

/** Approve with an optional note; the approval, with name and time, stands in for a signature. */
export function ApproveForm({ voucherId }: { voucherId: string }) {
  const router = useRouter();
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function run(action: "approve" | "reject") {
    let body: Record<string, unknown> = { action, note: note.trim() || null };
    if (action === "reject") {
      const reason = note.trim() || window.prompt("Why is it rejected? The preparer sees this.");
      if (!reason) return;
      body = { action, reason };
    }
    setBusy(true);
    setError(null);
    try {
      await api(`/api/vouchers/${voucherId}`, { body });
      router.refresh();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="space-y-3">
      <Field label="Note" hint="Optional when approving; the reason when rejecting">
        <Input value={note} onChange={(e) => setNote(e.target.value)} maxLength={500} />
      </Field>
      {error && (
        <p role="alert" className="text-[12.5px] text-negative">
          {error}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="primary" disabled={busy} onClick={() => run("approve")}>
          Approve
        </Button>
        <Button type="button" variant="danger" disabled={busy} onClick={() => run("reject")}>
          Reject
        </Button>
      </div>
    </div>
  );
}
