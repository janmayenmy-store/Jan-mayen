"use client";

import { useRouter } from "next/navigation";
import { useState, type ReactNode } from "react";
import { Plus, Trash2 } from "lucide-react";
import { Button, Field, Input, Select, Textarea } from "@/components/ui";
import { api } from "@/lib/client-api";

/** Posts to an ERP API, then refreshes the page; keeps the busy state, the error and the server's message. */
function useSubmit() {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  async function submit(url: string, body: unknown) {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await api<{ message?: string }>(url, { body });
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

const num = (v: string) => (v.trim() === "" ? null : Number(v.replace(/,/g, "")));
const str = (v: number | null | undefined) => (v === null || v === undefined ? "" : String(v));

/* ───────────── Draft inputs: adjustments and amounts brought forward ───────────── */

type Adjustment = { id: string; description: string; kind: "add" | "deduct"; stage: "business" | "total"; amount: number };
type Row = { id: string; description: string; kind: "add" | "deduct"; stage: "business" | "total"; amount: string };

export function TaxInputsForm({
  yearEnd,
  initial,
  firstComputation,
}: {
  yearEnd: string;
  initial: { adjustments: Adjustment[]; lossesBf?: number | null; unabsorbedCaBf?: number | null; note?: string | null };
  /** No final computation before this one, so the amounts brought forward come from the tax agent. */
  firstComputation: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() => initial.adjustments.map((a) => ({ ...a, amount: String(a.amount) })));
  const [lossesBf, setLossesBf] = useState(str(initial.lossesBf));
  const [caBf, setCaBf] = useState(str(initial.unabsorbedCaBf));
  const [note, setNote] = useState(initial.note ?? "");
  const { busy, error, message, submit } = useSubmit();
  const set = (i: number, patch: Partial<Row>) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)));

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submit("/api/accounting/tax/computations", {
      yearEnd,
      inputs: {
        adjustments: rows.map((r) => ({ id: r.id, description: r.description, kind: r.kind, stage: r.stage, amount: num(r.amount) ?? 0 })),
        lossesBf: firstComputation ? num(lossesBf) : null,
        unabsorbedCaBf: firstComputation ? num(caBf) : null,
        note: note.trim() || null,
      },
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      {firstComputation && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Business losses brought forward (RM)" hint="From the tax agent's last computation. Enter 0 if there are none.">
            <Input inputMode="decimal" value={lossesBf} onChange={(e) => setLossesBf(e.target.value)} placeholder="0.00" />
          </Field>
          <Field label="Unabsorbed capital allowances brought forward (RM)" hint="From the tax agent's last computation. Enter 0 if there are none.">
            <Input inputMode="decimal" value={caBf} onChange={(e) => setCaBf(e.target.value)} placeholder="0.00" />
          </Field>
        </div>
      )}

      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-[13px] font-semibold text-ink">Adjustments entered by hand</h3>
          <Button
            type="button"
            size="sm"
            onClick={() => setRows((rs) => [...rs, { id: "", description: "", kind: "add", stage: "business", amount: "" }])}
          >
            <Plus size={14} aria-hidden /> Add adjustment
          </Button>
        </div>
        {rows.length === 0 ? (
          <p className="text-[12.5px] text-mist">None. Add one for an item the account treatments do not cover, such as a penalty to add back, other income taxed separately, or an approved donation.</p>
        ) : (
          <div className="space-y-2">
            {rows.map((r, i) => (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_120px_190px_130px_36px] sm:items-end">
                <Field label={i === 0 ? "Description" : <span className="sr-only">Description</span>}>
                  <Input value={r.description} onChange={(e) => set(i, { description: e.target.value })} maxLength={200} required placeholder="e.g. Penalty for late filing" />
                </Field>
                <Field label={i === 0 ? "Add or deduct" : <span className="sr-only">Add or deduct</span>}>
                  <Select value={r.kind} onChange={(e) => set(i, { kind: e.target.value as Row["kind"] })}>
                    <option value="add">Add</option>
                    <option value="deduct">Deduct</option>
                  </Select>
                </Field>
                <Field label={i === 0 ? "Stage" : <span className="sr-only">Stage</span>}>
                  <Select value={r.stage} onChange={(e) => set(i, { stage: e.target.value as Row["stage"] })}>
                    <option value="business">Business income</option>
                    <option value="total">Total income</option>
                  </Select>
                </Field>
                <Field label={i === 0 ? "Amount (RM)" : <span className="sr-only">Amount (RM)</span>}>
                  <Input inputMode="decimal" value={r.amount} onChange={(e) => set(i, { amount: e.target.value })} required placeholder="0.00" className="text-right" />
                </Field>
                <Button type="button" variant="ghost" size="sm" aria-label={`Remove ${r.description || "adjustment"}`} onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
                  <Trash2 size={14} aria-hidden />
                </Button>
              </div>
            ))}
            <p className="text-[11.5px] text-mist">
              Business income: adjusts the adjusted income before capital allowances. Total income: an addition is other statutory income (for example interest taxed as a separate source); a deduction comes off the aggregate income (for example an approved donation).
            </p>
          </div>
        )}
      </div>

      <Field label="Note" hint="For the tax agent; printed with the computation's record.">
        <Textarea value={note} onChange={(e) => setNote(e.target.value)} maxLength={2000} rows={2} />
      </Field>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Save draft"}
        </Button>
        <Result error={error} message={message} />
      </div>
    </form>
  );
}

/* ───────────── Rates for a year of assessment ───────────── */

type Band = { upTo: number | null; ratePct: number };
type Preset = { id: string; label: string; bands: Band[]; smallValueMax: number | null; smallValueCap: number | null; source: string };
type BandRow = { upTo: string; ratePct: string };

export function RateSetForm({ presets, initial }: { presets: Preset[]; initial: { yearOfAssessment: number; bands: Band[]; smallValueMax: number | null; smallValueCap: number | null; source: string } | null }) {
  const [ya, setYa] = useState(initial ? String(initial.yearOfAssessment) : "");
  const [bands, setBands] = useState<BandRow[]>(() => (initial?.bands ?? [{ upTo: null, ratePct: 0 }]).map((b) => ({ upTo: str(b.upTo), ratePct: initial ? String(b.ratePct) : "" })));
  const [svMax, setSvMax] = useState(str(initial?.smallValueMax));
  const [svCap, setSvCap] = useState(str(initial?.smallValueCap));
  const [source, setSource] = useState(initial?.source ?? "");
  const { busy, error, message, submit } = useSubmit();

  function apply(id: string) {
    const p = presets.find((x) => x.id === id);
    if (!p) return;
    setBands(p.bands.map((b) => ({ upTo: str(b.upTo), ratePct: String(b.ratePct) })));
    setSvMax(str(p.smallValueMax));
    setSvCap(str(p.smallValueCap));
    setSource(p.source);
  }

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    await submit("/api/accounting/tax/rates", {
      yearOfAssessment: Number(ya),
      bands: bands.map((b, i) => ({ upTo: i === bands.length - 1 ? null : num(b.upTo), ratePct: num(b.ratePct) ?? 0 })),
      smallValueMax: num(svMax),
      smallValueCap: num(svCap),
      source,
    });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-5">
      <div className="grid gap-4 sm:grid-cols-[160px_1fr]">
        <Field label="Year of assessment *">
          <Input inputMode="numeric" value={ya} onChange={(e) => setYa(e.target.value)} required placeholder="e.g. 2026" />
        </Field>
        <Field label="Start from" hint="Fills the form with published figures and their source. Check them with the tax agent for the year before saving.">
          <Select defaultValue="" onChange={(e) => apply(e.target.value)}>
            <option value="">Choose…</option>
            {presets.map((p) => (
              <option key={p.id} value={p.id}>
                {p.label}
              </option>
            ))}
          </Select>
        </Field>
      </div>

      <div>
        <div className="mb-2 flex items-center justify-between gap-3">
          <h3 className="text-[13px] font-semibold text-ink">Chargeable income bands</h3>
          <Button type="button" size="sm" onClick={() => setBands((bs) => [...bs.slice(0, -1), { upTo: "", ratePct: "" }, bs[bs.length - 1]])} disabled={bands.length >= 10}>
            <Plus size={14} aria-hidden /> Add band
          </Button>
        </div>
        <div className="space-y-2">
          {bands.map((b, i) => {
            const last = i === bands.length - 1;
            const from = i === 0 ? "0" : bands[i - 1].upTo || "…";
            return (
              <div key={i} className="grid gap-2 sm:grid-cols-[1fr_160px_120px_36px] sm:items-center">
                <span className="text-[12.5px] text-graphite">{last ? (i === 0 ? "All chargeable income" : `Above RM ${from}`) : `From RM ${from} up to`}</span>
                {last ? <span className="text-[12px] text-mist">no upper limit</span> : <Input inputMode="decimal" aria-label={`Band ${i + 1} upper limit (RM)`} value={b.upTo} onChange={(e) => setBands((bs) => bs.map((x, j) => (j === i ? { ...x, upTo: e.target.value } : x)))} required placeholder="RM" className="text-right" />}
                <Input inputMode="decimal" aria-label={`Band ${i + 1} rate (%)`} value={b.ratePct} onChange={(e) => setBands((bs) => bs.map((x, j) => (j === i ? { ...x, ratePct: e.target.value } : x)))} required placeholder="%" className="text-right" />
                {bands.length > 1 && !last ? (
                  <Button type="button" variant="ghost" size="sm" aria-label={`Remove band ${i + 1}`} onClick={() => setBands((bs) => bs.filter((_, j) => j !== i))}>
                    <Trash2 size={14} aria-hidden />
                  </Button>
                ) : (
                  <span />
                )}
              </div>
            );
          })}
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Small value asset: most per asset (RM)" hint="Leave empty if there is no limit.">
          <Input inputMode="decimal" value={svMax} onChange={(e) => setSvMax(e.target.value)} />
        </Field>
        <Field label="Small value assets: most a year (RM)" hint="Leave empty if there is no limit.">
          <Input inputMode="decimal" value={svCap} onChange={(e) => setSvCap(e.target.value)} />
        </Field>
      </div>

      <Field label="Source *" hint="The public ruling, LHDN page or tax agent's advice these rates come from. Saved with your name as the person who confirmed them.">
        <Textarea value={source} onChange={(e) => setSource(e.target.value)} required rows={4} maxLength={4000} />
      </Field>

      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Confirm and save rates"}
        </Button>
        <Result error={error} message={message} />
      </div>
    </form>
  );
}

/* ───────────── Account treatments ───────────── */

type Treatment = "deductible" | "not_deductible" | "partly_deductible" | "taxable" | "not_taxable";
type AccountRow = {
  code: string;
  name: string;
  type: string;
  automatic: boolean;
  treatment: Treatment | null;
  deductiblePct: string | null;
  note: string | null;
  /** Ringgit, debit positive, for the selected year (activity not posted by the fixed-asset register). */
  residual: number;
  register: number;
  updatedBy: string | null;
};

export function TreatmentsForm({ accounts, expenseOptions, incomeOptions, yearLabel, children }: { accounts: AccountRow[]; expenseOptions: { id: Treatment; label: string }[]; incomeOptions: { id: Treatment; label: string }[]; yearLabel: string; children?: ReactNode }) {
  const [state, setState] = useState(() => Object.fromEntries(accounts.map((a) => [a.code, { treatment: a.treatment ?? "", pct: a.deductiblePct ? String(Number(a.deductiblePct)) : "", note: a.note ?? "" }])));
  const [onlyActive, setOnlyActive] = useState(true);
  const { busy, error, message, submit } = useSubmit();
  const fmt = (n: number) => n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  const shown = accounts.filter((a) => !onlyActive || a.residual !== 0 || a.register !== 0 || a.automatic || a.treatment);
  const missing = accounts.filter((a) => !a.automatic && a.residual !== 0 && !state[a.code].treatment).length;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    const items = accounts
      .filter((a) => !a.automatic)
      .filter((a) => {
        const s = state[a.code];
        return (s.treatment || null) !== a.treatment || (s.pct || null) !== (a.deductiblePct ? String(Number(a.deductiblePct)) : null) || (s.note || null) !== (a.note || null);
      })
      .map((a) => {
        const s = state[a.code];
        return { accountCode: a.code, treatment: (s.treatment || null) as Treatment | null, deductiblePct: s.treatment === "partly_deductible" ? num(s.pct) : null, note: s.note.trim() || null };
      });
    if (!items.length) return;
    await submit("/api/accounting/tax/treatments", { items });
  }

  return (
    <form onSubmit={onSubmit} className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <label className="flex items-center gap-2 text-[12.5px] text-graphite">
          <input type="checkbox" className="h-3.5 w-3.5 accent-ink" checked={onlyActive} onChange={(e) => setOnlyActive(e.target.checked)} />
          Only accounts with activity in {yearLabel} or a treatment set
        </label>
        {missing > 0 && <span className="text-[12px] font-semibold text-negative">{missing} account{missing === 1 ? "" : "s"} with activity still need{missing === 1 ? "s" : ""} a treatment</span>}
      </div>
      {children}
      <div className="jm-table-wrap">
        <table className="jm-table">
          <thead>
            <tr>
              <th>Account</th>
              <th className="r">{yearLabel} (Dr / Cr)</th>
              <th>Treatment</th>
              <th className="r">Deductible %</th>
              <th>Note</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((a) => {
              const s = state[a.code];
              const set = (patch: Partial<typeof s>) => setState((st) => ({ ...st, [a.code]: { ...st[a.code], ...patch } }));
              const needs = !a.automatic && a.residual !== 0 && !s.treatment;
              return (
                <tr key={a.code}>
                  <td>
                    <span className="num font-semibold">{a.code}</span> {a.name}
                    {a.updatedBy && a.treatment && <span className="block text-[11px] text-mist">Set by {a.updatedBy}</span>}
                  </td>
                  <td className="r num">
                    {a.residual === 0 ? <span className="text-mist">—</span> : `${fmt(Math.abs(a.residual))} ${a.residual > 0 ? "Dr" : "Cr"}`}
                    {a.register !== 0 && <span className="block text-[11px] text-mist">+ {fmt(Math.abs(a.register))} from the asset register</span>}
                  </td>
                  <td>
                    {a.automatic ? (
                      <span className="text-[12.5px] text-graphite">Added back automatically (tax expense)</span>
                    ) : (
                      <Select aria-label={`Treatment of ${a.code}`} value={s.treatment} onChange={(e) => set({ treatment: e.target.value })} className={needs ? "border-negative" : undefined}>
                        <option value="">{needs ? "Choose…" : "Not set"}</option>
                        {(a.type === "expense" ? expenseOptions : incomeOptions).map((o) => (
                          <option key={o.id} value={o.id}>
                            {o.label}
                          </option>
                        ))}
                      </Select>
                    )}
                  </td>
                  <td className="r">
                    {s.treatment === "partly_deductible" && <Input aria-label={`Deductible share of ${a.code} (%)`} inputMode="decimal" value={s.pct} onChange={(e) => set({ pct: e.target.value })} required className="w-[90px] text-right" />}
                  </td>
                  <td>{!a.automatic && <Input aria-label={`Note for ${a.code}`} value={s.note} onChange={(e) => set({ note: e.target.value })} maxLength={300} placeholder="Basis, e.g. agent's advice" />}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" variant="primary" disabled={busy}>
          {busy ? "Saving…" : "Save treatments"}
        </Button>
        <Result error={error} message={message} />
      </div>
    </form>
  );
}
