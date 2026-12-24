/**
 * Exchange rates and the period-end revaluation of foreign-currency payables.
 *
 * Rates are ringgit per 1 unit of the foreign currency, entered by hand or imported from a CSV (for example Bank
 * Negara Malaysia's published rates, downloaded from its site). Nothing is fetched automatically: no rate is used
 * that someone has not entered or imported.
 *
 * Revaluation at a month end restates each open foreign-currency supplier invoice, and each unused foreign-currency
 * supplier credit note, at the closing rate:
 *   Payable up (currency stronger):   Dr 4930 Unrealised exchange gain/(loss)  /  Cr 2000 (per supplier)
 *   Payable down (currency weaker):   Dr 2000 (per supplier)  /  Cr 4930
 * The entry is dated the month end and reversed the next day, so every document keeps the ringgit it was booked
 * at, and paying it later realises the whole difference in 4910 as before.
 *
 * Only payables are revalued. Bank accounts record ringgit only (no foreign balance is held), so a foreign-currency
 * bank account cannot be restated here; sales are in ringgit.
 */
import Papa from "papaparse";
import { and, desc, eq, lte, sql } from "drizzle-orm";
import { db, schema, type DbOrTx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { addDays, localDate } from "@/lib/dates";
import { DomainError } from "@/lib/errors";
import { fromSen, toSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { audit } from "@/lib/audit";
import { monthEnd, monthLabel } from "./fixed-assets";
import { lockDate, postEntry, reverseEntry } from "./ledger";

export class FxError extends DomainError {}

/** A closing rate may be this many days older than the period end (weekends, public holidays). */
export const MAX_RATE_AGE_DAYS = 7;
const MAX_IMPORT_ROWS = 5000;

const round2 = (n: number) => Math.round(n * 100) / 100;

/* ───────────────────────────── Rates ───────────────────────────── */

export type RateInput = { currency: string; rateDate: string; rate: number; note?: string | null };

function checkRate(input: RateInput, today: string) {
  const currency = String(input.currency ?? "").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new FxError("The currency must be a three-letter code such as USD");
  if (currency === "MYR") throw new FxError("Rates are ringgit per unit of a foreign currency; MYR needs none");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.rateDate ?? "") || Number.isNaN(Date.parse(input.rateDate))) throw new FxError("Enter the date of the rate as YYYY-MM-DD");
  if (input.rateDate > today) throw new FxError("A rate cannot be dated in the future");
  const rate = Number(input.rate);
  if (!Number.isFinite(rate) || rate <= 0) throw new FxError("The rate must be more than zero");
  if (rate > 100_000) throw new FxError("The rate looks too large: enter ringgit per 1 unit of the currency");
  if (Number(rate.toFixed(6)) === 0) throw new FxError(`${rate} is below the 6 decimal places rates are kept to; enter ringgit per 1 unit`);
  return { currency, rateDate: input.rateDate, rate: rate.toFixed(6) };
}

/** Saves the rate for a currency and date, replacing one already held for that date. */
export async function saveRate(userId: string, input: RateInput) {
  const r = checkRate(input, localDate());
  return db().transaction(async (tx) => {
    const [before] = await tx
      .select({ rate: schema.exchangeRates.rate })
      .from(schema.exchangeRates)
      .where(and(eq(schema.exchangeRates.currency, r.currency), eq(schema.exchangeRates.rateDate, r.rateDate)))
      .limit(1);
    const [row] = await tx
      .insert(schema.exchangeRates)
      .values({ ...r, source: "manual", note: input.note?.trim() || null, createdBy: userId })
      .onConflictDoUpdate({ target: [schema.exchangeRates.currency, schema.exchangeRates.rateDate], set: { rate: r.rate, source: "manual", note: input.note?.trim() || null, updatedAt: new Date() } })
      .returning();
    await audit(
      { userId, action: "fx.rate.save", entityType: "exchange_rate", entityId: row.id, summary: `${r.currency} ${r.rateDate}: ${before ? `${Number(before.rate)} → ` : ""}${Number(r.rate)}` },
      tx,
    );
    return { row, replaced: !!before };
  });
}

export async function deleteRate(userId: string, id: string) {
  return db().transaction(async (tx) => {
    const [row] = await tx.delete(schema.exchangeRates).where(eq(schema.exchangeRates.id, id)).returning();
    if (!row) throw new FxError("Rate not found");
    await audit({ userId, action: "fx.rate.delete", entityType: "exchange_rate", entityId: id, summary: `${row.currency} ${row.rateDate}: ${Number(row.rate)}` }, tx);
    return row;
  });
}

/**
 * Imports rates from CSV with the columns currency, date and rate (ringgit per 1 unit). The whole file is checked
 * first; if any row is wrong nothing is saved. Rates already held for a currency and date are replaced.
 */
export async function importRates(userId: string, text: string) {
  const parsed = Papa.parse<Record<string, string>>(String(text ?? "").replace(/^\uFEFF/, ""), { header: true, skipEmptyLines: "greedy", transformHeader: (h) => h.trim().toLowerCase() });
  const fields = parsed.meta.fields ?? [];
  const col = (...names: string[]) => names.find((n) => fields.includes(n));
  const cCurrency = col("currency", "ccy");
  const cDate = col("date", "rate_date", "rate date");
  const cRate = col("rate", "myr_per_unit", "myr per unit");
  if (!cCurrency || !cDate || !cRate) throw new FxError("The file needs the columns currency, date and rate (ringgit per 1 unit)");
  if (!parsed.data.length) throw new FxError("The file has no rows");
  if (parsed.data.length > MAX_IMPORT_ROWS) throw new FxError(`Import at most ${MAX_IMPORT_ROWS} rows at a time`);
  const today = localDate();
  const errors: string[] = [];
  const seen = new Set<string>();
  const rows: ReturnType<typeof checkRate>[] = [];
  parsed.data.forEach((raw, i) => {
    const rowNo = i + 2; // the header is row 1
    try {
      const rateText = String(raw[cRate] ?? "").replace(/,/g, "").trim();
      if (!rateText) throw new FxError("the rate is blank");
      const r = checkRate({ currency: raw[cCurrency], rateDate: String(raw[cDate] ?? "").trim(), rate: Number(rateText) }, today);
      const key = `${r.currency}|${r.rateDate}`;
      if (seen.has(key)) throw new FxError(`${r.currency} on ${r.rateDate} appears twice`);
      seen.add(key);
      rows.push(r);
    } catch (e) {
      errors.push(`row ${rowNo}: ${(e as Error).message}`);
    }
  });
  if (errors.length) throw new FxError(`Nothing was imported. ${errors.slice(0, 5).join("; ")}${errors.length > 5 ? `; and ${errors.length - 5} more` : ""}`);
  return db().transaction(async (tx) => {
    let replaced = 0;
    for (const r of rows) {
      const res = await tx
        .insert(schema.exchangeRates)
        .values({ ...r, source: "import", createdBy: userId })
        .onConflictDoUpdate({ target: [schema.exchangeRates.currency, schema.exchangeRates.rateDate], set: { rate: r.rate, source: "import", updatedAt: new Date() } })
        .returning({ inserted: sql<boolean>`(xmax = 0)` });
      if (!res[0]?.inserted) replaced++;
    }
    const currencies = [...new Set(rows.map((r) => r.currency))].sort();
    await audit({ userId, action: "fx.rate.import", entityType: "exchange_rate", summary: `${rows.length} rates (${currencies.join(", ")}), ${replaced} replaced` }, tx);
    return { saved: rows.length, replaced, currencies };
  });
}

/** The latest rate for a currency dated on or before `date`, with how old it is. */
export async function rateOn(tx: DbOrTx, currency: string, date: string) {
  const [row] = await tx
    .select({ rate: schema.exchangeRates.rate, rateDate: schema.exchangeRates.rateDate })
    .from(schema.exchangeRates)
    .where(and(eq(schema.exchangeRates.currency, currency), lte(schema.exchangeRates.rateDate, date)))
    .orderBy(desc(schema.exchangeRates.rateDate))
    .limit(1);
  if (!row) return null;
  return { rate: Number(row.rate), rateDate: row.rateDate, stale: row.rateDate < addDays(date, -MAX_RATE_AGE_DAYS) };
}

/** The most recent rate held for each currency on or before `asOf`, for prefilling document forms. */
export async function latestRates(asOf: string = localDate()) {
  const res = await db().execute<{ currency: string; rate: string; rate_date: string }>(sql`
    SELECT DISTINCT ON (currency) currency, rate::text, rate_date::text FROM exchange_rates WHERE rate_date <= ${asOf} ORDER BY currency, rate_date DESC`);
  return Object.fromEntries(res.rows.map((r) => [r.currency, { rate: Number(r.rate), rateDate: r.rate_date }])) as Record<string, { rate: number; rateDate: string }>;
}

/* ───────────────────────────── Revaluation ───────────────────────────── */

export type RevaluationLine = {
  kind: "invoice" | "credit_note";
  supplierId: string;
  supplier: string;
  supplierInvoiceId: string | null;
  creditNoteId: string | null;
  documentNo: string;
  currency: string;
  bookedRate: number;
  closingRate: number;
  rateDate: string;
  openForeign: number;
  bookedSen: number;
  revaluedSen: number;
  /** Positive raises what is owed (a loss); negative lowers it (a gain). */
  payableChangeSen: number;
};

type OpenItem = Omit<RevaluationLine, "closingRate" | "rateDate" | "revaluedSen" | "payableChangeSen">;

/**
 * Foreign-currency invoices and credit notes open at the end of `periodEnd`: dated on or before it, less payments
 * dated on or before it and credit used on or before it. Void documents and void payments are left out.
 */
async function openForeignItems(tx: DbOrTx, periodEnd: string): Promise<OpenItem[]> {
  const invoices = await tx.execute<{ id: string; supplier_id: string; supplier: string; doc: string; currency: string; rate: string; total: string; total_myr: string; settled: string }>(sql`
    SELECT i.id, i.supplier_id, s.name AS supplier, i.supplier_invoice_no || ' (' || i.internal_no || ')' AS doc, i.currency, i.exchange_rate::text AS rate, i.total::text, i.total_myr::text,
           (i.withheld_myr + COALESCE((SELECT SUM(a.amount_myr + a.fx_difference_myr) FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
                      WHERE a.supplier_invoice_id = i.id AND p.status = 'posted' AND p.payment_date <= ${periodEnd}), 0)
          + COALESCE((SELECT SUM(c.amount_myr) FROM supplier_credit_applications c WHERE c.supplier_invoice_id = i.id AND c.kind = 'invoice' AND c.applied_date <= ${periodEnd}), 0))::text AS settled
    FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id
    WHERE i.currency <> 'MYR' AND i.status IN ('posted', 'partially_paid', 'paid') AND i.invoice_date <= ${periodEnd}
    ORDER BY s.name, i.invoice_date, i.internal_no`);
  const credits = await tx.execute<{ id: string; supplier_id: string; supplier: string; doc: string; currency: string; rate: string; total: string; total_myr: string; used: string }>(sql`
    SELECT c.id, c.supplier_id, s.name AS supplier, c.supplier_credit_note_no || ' (' || c.credit_no || ')' AS doc, c.currency, c.exchange_rate::text AS rate, c.total::text, c.total_myr::text,
           COALESCE((SELECT SUM(a.amount_myr) FROM supplier_credit_applications a WHERE a.credit_note_id = c.id AND a.applied_date <= ${periodEnd}), 0)::text AS used
    FROM supplier_credit_notes c JOIN suppliers s ON s.id = c.supplier_id
    WHERE c.currency <> 'MYR' AND c.status IN ('posted', 'partially_applied', 'applied') AND c.credit_date <= ${periodEnd}
    ORDER BY s.name, c.credit_date, c.credit_no`);
  const items: OpenItem[] = [];
  const add = (kind: "invoice" | "credit_note", r: { id: string; supplier_id: string; supplier: string; doc: string; currency: string; rate: string; total: string; total_myr: string }, consumed: string) => {
    const totalMyrSen = toSen(r.total_myr);
    const bookedSen = totalMyrSen - toSen(consumed);
    if (bookedSen <= 0 || totalMyrSen <= 0) return;
    items.push({
      kind,
      supplierId: r.supplier_id,
      supplier: r.supplier,
      supplierInvoiceId: kind === "invoice" ? r.id : null,
      creditNoteId: kind === "credit_note" ? r.id : null,
      documentNo: r.doc,
      currency: r.currency,
      bookedRate: Number(r.rate),
      // The open share of the document, in its own currency.
      openForeign: round2((Number(r.total) * bookedSen) / totalMyrSen),
      bookedSen,
    });
  };
  for (const r of invoices.rows) add("invoice", r, r.settled);
  for (const r of credits.rows) add("credit_note", r, r.used);
  return items;
}

function periodOf(month: string) {
  if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(month ?? "")) throw new FxError("Choose the month to revalue");
  const periodEnd = monthEnd(`${month}-01`);
  return { periodEnd, reversalDate: addDays(periodEnd, 1), label: monthLabel(`${month}-01`) };
}

/** What a revaluation at the end of `month` (YYYY-MM) would post, without posting it. */
export async function previewRevaluation(month: string, tx: DbOrTx = db()) {
  const { periodEnd, reversalDate, label } = periodOf(month);
  const items = await openForeignItems(tx, periodEnd);
  const currencies = [...new Set(items.map((i) => i.currency))].sort();
  const rates = new Map<string, { rate: number; rateDate: string }>();
  const missing: { currency: string; latest: { rate: number; rateDate: string } | null }[] = [];
  for (const c of currencies) {
    const r = await rateOn(tx, c, periodEnd);
    if (r && !r.stale) rates.set(c, r);
    else missing.push({ currency: c, latest: r ? { rate: r.rate, rateDate: r.rateDate } : null });
  }
  const lines: RevaluationLine[] = items
    .filter((i) => rates.has(i.currency))
    .map((i) => {
      const { rate, rateDate } = rates.get(i.currency)!;
      const revaluedSen = Math.round(i.openForeign * rate * 100);
      const diff = revaluedSen - i.bookedSen;
      return { ...i, closingRate: rate, rateDate, revaluedSen, payableChangeSen: i.kind === "invoice" ? diff : -diff };
    });
  const payableChangeSen = lines.reduce((a, l) => a + l.payableChangeSen, 0);
  const [existing] = await tx
    .select({ id: schema.fxRevaluations.id, runNo: schema.fxRevaluations.runNo })
    .from(schema.fxRevaluations)
    .where(and(eq(schema.fxRevaluations.periodEnd, periodEnd), eq(schema.fxRevaluations.status, "posted")))
    .limit(1);
  return { month, label, periodEnd, reversalDate, lines, missing, payableChangeSen, gainSen: -payableChangeSen, existing: existing ?? null };
}

/** Posts the revaluation at the end of `month` (YYYY-MM) and its reversal on the next day. */
export async function postRevaluation(userId: string, month: string) {
  const { periodEnd, label } = periodOf(month);
  if (periodEnd > localDate()) throw new FxError(`${label} has not ended yet; revalue on or after ${periodEnd}`);
  return db().transaction(async (tx) => {
    // One run per period end, even when two people post at once.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('fx_revaluation'), hashtext(${periodEnd}))`);
    const lock = await lockDate(tx);
    if (lock && periodEnd <= lock) throw new FxError(`${label} is in a locked period (locked up to ${lock})`);
    const p = await previewRevaluation(month, tx);
    if (p.existing) throw new FxError(`${label} is already revalued (${p.existing.runNo}); cancel that run to post it again`);
    if (p.missing.length)
      throw new FxError(
        `No closing rate for ${p.missing.map((m) => (m.latest ? `${m.currency} (latest held is ${m.latest.rateDate})` : m.currency)).join(", ")} within ${MAX_RATE_AGE_DAYS} days before ${periodEnd}. Add it under Exchange rates.`,
      );
    const changing = p.lines.filter((l) => l.payableChangeSen !== 0);
    if (!changing.length) throw new FxError(p.lines.length ? `The closing rates match the booked rates; there is nothing to post for ${label}` : `No foreign-currency payables were open at ${periodEnd}`);

    const runNo = await nextNumber(tx, "FXR");
    const [run] = await tx.insert(schema.fxRevaluations).values({ runNo, periodEnd: p.periodEnd, reversalDate: p.reversalDate, netMyr: fromSen(p.gainSen), createdBy: userId }).returning();
    await tx.insert(schema.fxRevaluationLines).values(
      p.lines.map((l) => ({
        revaluationId: run.id,
        kind: l.kind,
        supplierId: l.supplierId,
        supplierInvoiceId: l.supplierInvoiceId,
        creditNoteId: l.creditNoteId,
        documentNo: l.documentNo,
        currency: l.currency,
        bookedRate: String(l.bookedRate),
        closingRate: String(l.closingRate),
        rateDate: l.rateDate,
        openForeign: l.openForeign.toFixed(2),
        bookedMyr: fromSen(l.bookedSen),
        revaluedMyr: fromSen(l.revaluedSen),
        payableChangeMyr: fromSen(l.payableChangeSen),
      })),
    );

    const bySupplier = new Map<string, number>();
    for (const l of changing) bySupplier.set(l.supplierId, (bySupplier.get(l.supplierId) ?? 0) + l.payableChangeSen);
    const lines = (sign: 1 | -1) => {
      const out: { account: string; debit?: number; credit?: number; supplierId?: string; description: string }[] = [];
      for (const [supplierId, change] of bySupplier) {
        const c = change * sign;
        if (c > 0) out.push({ account: ACC.payable, credit: c, supplierId, description: "Open foreign-currency balance at the closing rate" });
        else if (c < 0) out.push({ account: ACC.payable, debit: -c, supplierId, description: "Open foreign-currency balance at the closing rate" });
      }
      const net = p.payableChangeSen * sign;
      if (net > 0) out.push({ account: ACC.fxUnrealised, debit: net, description: "Unrealised exchange loss" });
      else if (net < 0) out.push({ account: ACC.fxUnrealised, credit: -net, description: "Unrealised exchange gain" });
      return out;
    };
    const rates = [...new Map(p.lines.map((l) => [l.currency, `${l.currency} ${l.closingRate}`])).values()].join(", ");
    await postEntry(tx, { date: p.periodEnd, description: `Unrealised exchange revaluation of foreign-currency payables at ${p.periodEnd} (${rates})`, sourceType: "fx_revaluation", sourceId: run.id, lines: lines(1), userId });
    await postEntry(tx, {
      date: p.reversalDate,
      description: `Reversal of the ${p.periodEnd} exchange revaluation (${runNo})`,
      sourceType: "fx_revaluation",
      sourceId: run.id,
      sourceEvent: "reverse",
      lines: lines(-1),
      userId,
    });
    await audit({ userId, action: "fx.revaluation.post", entityType: "fx_revaluation", entityId: run.id, summary: `${runNo} ${label}: ${p.lines.length} documents, net ${p.gainSen >= 0 ? "gain" : "loss"} RM ${fromSen(Math.abs(p.gainSen))}` }, tx);
    return { id: run.id, runNo, periodEnd: p.periodEnd, gain: fromSen(p.gainSen), documents: p.lines.length };
  });
}

/** Cancels a run posted in error: both its entries are reversed on their own dates. */
export async function cancelRevaluation(userId: string, id: string, reason: string) {
  if (!reason?.trim()) throw new FxError("Give a reason");
  return db().transaction(async (tx) => {
    const [run] = await tx.select().from(schema.fxRevaluations).where(eq(schema.fxRevaluations.id, id)).for("update").limit(1);
    if (!run) throw new FxError("Revaluation not found");
    if (run.status !== "posted") throw new FxError("This revaluation is already cancelled");
    const lock = await lockDate(tx);
    if (lock && run.periodEnd <= lock) throw new FxError(`The period ending ${run.periodEnd} is locked (up to ${lock}); reopen it first`);
    const entries = await tx
      .select({ id: schema.journalEntries.id, event: schema.journalEntries.sourceEvent, date: schema.journalEntries.entryDate })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "fx_revaluation"), eq(schema.journalEntries.sourceId, id), sql`${schema.journalEntries.reversalOfId} IS NULL`));
    for (const e of entries) await reverseEntry(tx, e.id, e.event === "reverse" ? run.reversalDate : run.periodEnd, userId, `Revaluation ${run.runNo} cancelled: ${reason.trim()}`);
    await tx.update(schema.fxRevaluations).set({ status: "cancelled", cancelledAt: new Date(), cancelledBy: userId, cancelReason: reason.trim() }).where(eq(schema.fxRevaluations.id, id));
    await audit({ userId, action: "fx.revaluation.cancel", entityType: "fx_revaluation", entityId: id, summary: `${run.runNo}: ${reason.trim()}` }, tx);
    return { runNo: run.runNo };
  });
}
