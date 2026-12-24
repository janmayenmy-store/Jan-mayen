"use client";

import { useRouter } from "next/navigation";
import { useMemo, useState } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/client-api";

function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  async function submit(url: string, body: unknown, method?: string) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api<{ message?: string }>(url, { body, method });
      setMessage(res?.message ?? "Saved.");
      router.refresh();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  return { busy, error, message, submit };
}

function Result({ error, message }: { error: string | null; message: string | null }) {
  if (error)
    return (
      <p role="alert" className="text-[12px] text-negative">
        {error}
      </p>
    );
  if (message) return <p className="text-[12px] text-positive">{message}</p>;
  return null;
}

/* ───────────── Codes ───────────── */

export type CodeValues = { code: string; label: string; section: string; ratePct: number; base: "gross" | "services_in_malaysia"; form: string; source: string; active?: boolean };
type CodeChoice = CodeValues & { id?: string };

const BASES = [
  { value: "gross", label: "The whole amount paid or credited" },
  { value: "services_in_malaysia", label: "Only the part for services performed in Malaysia" },
] as const;

/** Adds a code (from a preset or from scratch) or changes one. Saving records the user as having confirmed it. */
export function WithholdingCodeForm({ presets, codes }: { presets: CodeValues[]; codes: CodeChoice[] }) {
  const blank: CodeValues = { code: "", label: "", section: "", ratePct: 0, base: "gross", form: "", source: "", active: true };
  const [start, setStart] = useState("");
  const [v, setV] = useState<CodeValues & { rate: string }>({ ...blank, rate: "" });
  const editing = start.startsWith("code:") ? codes.find((c) => c.id === start.slice(5)) : undefined;
  const { busy, error, message, submit } = useSubmit();
  const set = (patch: Partial<typeof v>) => setV((x) => ({ ...x, ...patch }));

  function choose(value: string) {
    setStart(value);
    const from = value.startsWith("preset:") ? presets.find((p) => p.code === value.slice(7)) : value.startsWith("code:") ? codes.find((c) => c.id === value.slice(5)) : undefined;
    const base = from ?? blank;
    setV({ ...blank, ...base, active: base.active ?? true, rate: base.ratePct ? String(base.ratePct) : "" });
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const body = { code: v.code, label: v.label, section: v.section, ratePct: Number(v.rate), base: v.base, form: v.form, source: v.source, active: v.active ?? true };
    const ok = editing ? await submit(`/api/accounting/withholding/codes/${editing.id}`, body, "PUT") : await submit("/api/accounting/withholding/codes", body);
    if (ok && !editing) choose("");
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <Field label="Start from" hint="A preset fills the form from LHDN's published documents. Check it with your tax agent before saving.">
        <Select value={start} onChange={(e) => choose(e.target.value)} aria-label="Start from">
          <option value="">A new code</option>
          <optgroup label="Presets">
            {presets
              .filter((p) => !codes.some((c) => c.code === p.code))
              .map((p) => (
                <option key={p.code} value={`preset:${p.code}`}>
                  {p.code} · {p.label} ({p.ratePct}%)
                </option>
              ))}
          </optgroup>
          {codes.length > 0 && (
            <optgroup label="Change a saved code">
              {codes.map((c) => (
                <option key={c.id} value={`code:${c.id}`}>
                  {c.code} · {c.label}
                </option>
              ))}
            </optgroup>
          )}
        </Select>
      </Field>
      <div className="grid gap-4 md:grid-cols-4">
        <Field label="Code">
          <Input value={v.code} onChange={(e) => set({ code: e.target.value })} placeholder="e.g. 109B" required />
        </Field>
        <Field label="Section of the Income Tax Act">
          <Input value={v.section} onChange={(e) => set({ section: e.target.value })} placeholder="e.g. Section 109B" required />
        </Field>
        <Field label="Rate (%)">
          <Input value={v.rate} onChange={(e) => set({ rate: e.target.value })} inputMode="decimal" className="text-right" required aria-label="Rate (%)" />
        </Field>
        <Field label="Remitted on form">
          <Input value={v.form} onChange={(e) => set({ form: e.target.value })} placeholder="e.g. CP37D" required />
        </Field>
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <Field label="Payment it applies to">
          <Input value={v.label} onChange={(e) => set({ label: e.target.value })} required />
        </Field>
        <Field label="Rate applies to">
          <Select value={v.base} onChange={(e) => set({ base: e.target.value as CodeValues["base"] })}>
            {BASES.map((b) => (
              <option key={b.value} value={b.value}>
                {b.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>
      <Field label="Source" hint="The LHDN document, public ruling or tax agent's advice the rate and form come from.">
        <Textarea value={v.source} onChange={(e) => set({ source: e.target.value })} required />
      </Field>
      {editing && (
        <label className="flex items-center gap-2 text-[13px]">
          <input type="checkbox" checked={v.active ?? true} onChange={(e) => set({ active: e.target.checked })} /> In use (codes no longer in use cannot be added to invoices)
        </label>
      )}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : editing ? `Confirm and save ${editing.code}` : "Confirm and save code"}
        </Button>
        <Result error={error} message={message} />
      </div>
    </form>
  );
}

/* ───────────── On a draft supplier invoice ───────────── */

type CodeOption = { id: string; code: string; label: string; ratePct: number; base: string; form: string };
type Line = { codeId: string; base: string; rate: string; note: string };

export function InvoiceWithholdingForm({
  invoiceId,
  codes,
  totalMyr,
  initial,
  suggestedCodeId,
}: {
  invoiceId: string;
  codes: CodeOption[];
  totalMyr: number;
  initial: { codeId: string; baseMyr: number; ratePct: number; rateNote: string | null }[];
  suggestedCodeId: string | null;
}) {
  const [lines, setLines] = useState<Line[]>(() =>
    initial.length
      ? initial.map((l) => ({ codeId: l.codeId, base: String(l.baseMyr), rate: String(l.ratePct), note: l.rateNote ?? "" }))
      : suggestedCodeId
        ? [{ codeId: suggestedCodeId, base: String(totalMyr), rate: String(codes.find((c) => c.id === suggestedCodeId)?.ratePct ?? ""), note: "" }]
        : [],
  );
  const { busy, error, message, submit } = useSubmit();
  const set = (i: number, patch: Partial<Line>) => setLines((ls) => ls.map((l, j) => (j === i ? { ...l, ...patch } : l)));
  const codeOf = (id: string) => codes.find((c) => c.id === id);
  const withheld = useMemo(() => lines.reduce((a, l) => a + Math.round((Number(l.base || 0) * 100 * Number(l.rate || 0)) / 100) / 100, 0), [lines]);

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submit(
      `/api/purchasing/invoices/${invoiceId}/withholding`,
      {
        lines: lines.map((l) => {
          const c = codeOf(l.codeId);
          const rate = Number(l.rate);
          return { codeId: l.codeId, baseMyr: Number(l.base), ratePct: c && rate !== c.ratePct ? rate : null, rateNote: l.note.trim() || null };
        }),
      },
      "PUT",
    );
  }

  if (!codes.length) return <p className="text-[13px] text-mist">No withholding tax codes are in use yet. Add them in Accounting → Withholding tax.</p>;
  return (
    <form onSubmit={onSubmit} className="space-y-3">
      {lines.map((l, i) => {
        const c = codeOf(l.codeId);
        const differs = c && l.rate !== "" && Number(l.rate) !== c.ratePct;
        return (
          <div key={i} className="grid items-end gap-3 rounded-2xl bg-fog p-3 md:grid-cols-[2fr_1fr_0.7fr_2fr_auto]">
            <Field label="Code">
              <Select value={l.codeId} onChange={(e) => set(i, { codeId: e.target.value, rate: String(codeOf(e.target.value)?.ratePct ?? "") })} aria-label={`Code, line ${i + 1}`}>
                <option value="">Choose…</option>
                {codes.map((o) => (
                  <option key={o.id} value={o.id}>
                    {o.code} · {o.label} ({o.ratePct}%, {o.form})
                  </option>
                ))}
              </Select>
            </Field>
            <Field label="Amount it applies to (RM)" hint={c?.base === "services_in_malaysia" ? "Services performed in Malaysia only" : undefined}>
              <Input value={l.base} onChange={(e) => set(i, { base: e.target.value })} inputMode="decimal" className="text-right" aria-label={`Amount it applies to, line ${i + 1}`} />
            </Field>
            <Field label="Rate (%)">
              <Input value={l.rate} onChange={(e) => set(i, { rate: e.target.value })} inputMode="decimal" className="text-right" aria-label={`Rate, line ${i + 1}`} />
            </Field>
            <Field label={differs ? "Why this rate (required)" : "Note"}>
              <Input value={l.note} onChange={(e) => set(i, { note: e.target.value })} placeholder={differs ? "e.g. Malaysia–Singapore DTA; certificate of residence on file" : ""} aria-label={`Note, line ${i + 1}`} />
            </Field>
            <Button type="button" variant="ghost" size="sm" onClick={() => setLines((ls) => ls.filter((_, j) => j !== i))} aria-label={`Remove line ${i + 1}`}>
              <Trash2 className="size-4" />
            </Button>
          </div>
        );
      })}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="button" size="sm" onClick={() => setLines((ls) => [...ls, { codeId: "", base: String(totalMyr), rate: "", note: "" }])}>
          <Plus className="size-4" /> Add withholding tax
        </Button>
        <span className="text-[13px] text-mist">
          Withheld RM {withheld.toFixed(2)} · supplier is paid RM {(totalMyr - withheld).toFixed(2)}
        </span>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" size="sm" disabled={busy}>
          {busy ? "Saving…" : lines.length ? "Save withholding tax" : initial.length ? "Remove withholding tax" : "Save"}
        </Button>
        <Result error={error} message={message} />
      </div>
    </form>
  );
}

/* ───────────── Remittance to LHDN ───────────── */

type Item = { id: string; form: string; code: string; supplier: string; invoice: string; amountMyr: string; dueOn: string; overdue: boolean };

export function RemittanceForm({ items, banks, today }: { items: Item[]; banks: { id: string; name: string }[]; today: string }) {
  const forms = [...new Set(items.map((i) => i.form))].sort();
  const [form, setForm] = useState(forms[0] ?? "");
  const [chosen, setChosen] = useState<Set<string>>(() => new Set(items.filter((i) => i.form === forms[0]).map((i) => i.id)));
  const [date, setDate] = useState(today);
  const [bank, setBank] = useState(banks[0]?.id ?? "");
  const [reference, setReference] = useState("");
  const [note, setNote] = useState("");
  const { busy, error, message, submit } = useSubmit();
  const ofForm = items.filter((i) => i.form === form);
  const total = ofForm.filter((i) => chosen.has(i.id)).reduce((a, i) => a + Number(i.amountMyr), 0);

  function pickForm(f: string) {
    setForm(f);
    setChosen(new Set(items.filter((i) => i.form === f).map((i) => i.id)));
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submit("/api/accounting/withholding/remittances", { lineIds: ofForm.filter((i) => chosen.has(i.id)).map((i) => i.id), paymentDate: date, bankAccountId: bank, reference: reference.trim() || null, note: note.trim() || null });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="grid gap-4 md:grid-cols-4">
        <Field label="Form">
          <Select value={form} onChange={(e) => pickForm(e.target.value)} aria-label="Form">
            {forms.map((f) => (
              <option key={f}>{f}</option>
            ))}
          </Select>
        </Field>
        <Field label="Paid to LHDN on">
          <Input type="date" value={date} onChange={(e) => setDate(e.target.value)} required aria-label="Paid to LHDN on" />
        </Field>
        <Field label="Paid from">
          <Select value={bank} onChange={(e) => setBank(e.target.value)} aria-label="Paid from">
            {banks.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name}
              </option>
            ))}
          </Select>
        </Field>
        <Field label="LHDN reference" hint="e-WHT or receipt number">
          <Input value={reference} onChange={(e) => setReference(e.target.value)} aria-label="LHDN reference" />
        </Field>
      </div>
      <ul className="space-y-1 text-[13px]">
        {ofForm.map((i) => (
          <li key={i.id}>
            <label className="flex flex-wrap items-center gap-2">
              <input
                type="checkbox"
                checked={chosen.has(i.id)}
                onChange={(e) =>
                  setChosen((s) => {
                    const n = new Set(s);
                    if (e.target.checked) n.add(i.id);
                    else n.delete(i.id);
                    return n;
                  })
                }
              />
              <span className="font-semibold">{i.code}</span> {i.supplier} · {i.invoice} · RM {Number(i.amountMyr).toFixed(2)} · due {i.dueOn}
              {i.overdue && <span className="text-negative">late</span>}
            </label>
          </li>
        ))}
      </ul>
      <Field label="Note">
        <Input value={note} onChange={(e) => setNote(e.target.value)} aria-label="Note" />
      </Field>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy || total <= 0}>
          {busy ? "Recording…" : `Record RM ${total.toFixed(2)} paid on ${form || "the form"}`}
        </Button>
        <Result error={error} message={message} />
      </div>
    </form>
  );
}
