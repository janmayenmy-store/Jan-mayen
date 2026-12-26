/**
 * Withholding tax (WHT) on payments to suppliers, mainly non-residents (Income Tax Act 1967, Part V Schedule 1).
 *
 * Codes. Each code carries its rate, its section of the Act, what the rate applies to (the whole amount, or only
 * the part for services performed in Malaysia), the form it is remitted on (CP37, CP37A, CP37D ...) and where it
 * was confirmed. Nothing is assumed: presets from LHDN's published documents are only starting points; a code is
 * saved, with the user recorded as having confirmed it, only when the user saves it. A double tax agreement may
 * lower the rate for one supplier: that is entered on the invoice, with the reason.
 *
 * Invoices. Withholding is entered on a draft supplier invoice (one line per code; section 107A needs two, 10%
 * and 3%). When the invoice is posted the amount is credited to the supplier, so the tax is deducted then:
 *     Dr 2000 Accounts Payable (the supplier)   Cr 2390 Withholding Tax Payable
 * The invoice's open balance drops to what the supplier is to receive. LHDN's deadline is one month after paying
 * or crediting, whichever is earlier; crediting is the posting, so the deadline runs from the invoice date.
 *
 * Remittance. Lines are remitted to LHDN together on one form: Dr 2390, Cr the bank. LHDN adds 10% of an amount
 * paid late; the ERP flags late lines but does not compute or post that increase.
 */
import { and, asc, desc, eq, inArray, isNotNull, isNull, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type DbOrTx, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { localDate } from "@/lib/dates";
import { fromSen, toSen, type Sen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import type { ReportDoc } from "@/lib/export";
import { postEntry, reverseEntry } from "./ledger";
import { recordDirectVoucher } from "./voucher-records";

export class WithholdingError extends DomainError {}

type InvoiceRow = typeof schema.supplierInvoices.$inferSelect;

/* ───────────────────────────── Codes ───────────────────────────── */

export const BASE_LABELS: Record<schema.WithholdingBase, string> = {
  gross: "The whole amount paid or credited",
  services_in_malaysia: "Only the part for services performed in Malaysia",
};

const LHDN_2023 = "LHDN, Cukai Pegangan (2023), hasil.gov.my/wp-content/uploads/2023_Cukai-Pegangan-_-Lembaga-Hasil-Dalam-Negeri-Malaysia.pdf";

/**
 * Starting points for the code form, each with its source. None is used until the user saves it, which records the
 * user as having confirmed it. Sections whose rate or form could not be confirmed from LHDN's documents are not
 * offered; add them as codes of your own once your tax agent confirms them.
 */
export const WHT_PRESETS: { code: string; label: string; section: string; ratePct: number; base: schema.WithholdingBase; form: string; source: string }[] = [
  {
    code: "107A-10",
    label: "Contract payment to a non-resident contractor: contractor's tax",
    section: "Section 107A(1)(a)",
    ratePct: 10,
    base: "services_in_malaysia",
    form: "CP37A",
    source: `${LHDN_2023}; LHDN form CP37A (PIN 1/2024): 10% under paragraph 107A(1)(a), on the service portion of the contract.`,
  },
  {
    code: "107A-3",
    label: "Contract payment to a non-resident contractor: employees' tax",
    section: "Section 107A(1)(b)",
    ratePct: 3,
    base: "services_in_malaysia",
    form: "CP37A",
    source: `${LHDN_2023}; LHDN form CP37A (PIN 1/2024): 3% under paragraph 107A(1)(b), on the service portion of the contract.`,
  },
  {
    code: "109-INT",
    label: "Interest paid to a non-resident",
    section: "Section 109",
    ratePct: 15,
    base: "gross",
    form: "CP37",
    source: `${LHDN_2023}; LHDN form CP37 (PIN 1/2024): interest 15%.`,
  },
  {
    code: "109-ROY",
    label: "Royalty paid to a non-resident",
    section: "Section 109",
    ratePct: 10,
    base: "gross",
    form: "CP37",
    source: `${LHDN_2023}; LHDN form CP37 (PIN 1/2024): royalty 10%.`,
  },
  {
    code: "109B",
    label: "Special classes of income to a non-resident: advice, assistance, services, rent for movable property",
    section: "Section 109B",
    ratePct: 10,
    base: "services_in_malaysia",
    form: "CP37D",
    source: `${LHDN_2023}: section 109B, 10%, form CP37D; only the part attributable to services performed in Malaysia (Public Ruling 10/2019, check it is current).`,
  },
];

export const codeInput = z.object({
  code: z
    .string()
    .trim()
    .toUpperCase()
    .regex(/^[A-Z0-9][A-Z0-9-]{1,23}$/, "Use 2–24 letters, digits or dashes, e.g. 109B"),
  label: z.string().trim().min(3, "Describe the payment").max(200),
  section: z.string().trim().min(3, "Name the section of the Income Tax Act").max(80),
  ratePct: z.coerce.number().gt(0, "Enter the rate").max(100),
  base: z.enum(["gross", "services_in_malaysia"]),
  form: z.string().trim().toUpperCase().min(2, "Name the form it is remitted on, e.g. CP37D").max(20),
  source: z.string().trim().min(10, "Say where the rate comes from (LHDN document, public ruling or your tax agent's advice)").max(1000),
  active: z.boolean().default(true),
});
export type CodeInput = z.input<typeof codeInput>;

export async function listWithholdingCodes(opts: { activeOnly?: boolean } = {}) {
  return db()
    .select({ c: schema.withholdingTaxCodes, confirmedByName: schema.users.name })
    .from(schema.withholdingTaxCodes)
    .leftJoin(schema.users, eq(schema.users.id, schema.withholdingTaxCodes.confirmedBy))
    .where(opts.activeOnly ? eq(schema.withholdingTaxCodes.active, true) : undefined)
    .orderBy(asc(schema.withholdingTaxCodes.code));
}

/** Creates or changes a code. Saving records the user as having confirmed its rate, form and source. */
export async function saveWithholdingCode(userId: string, id: string | null, raw: unknown) {
  const input = codeInput.parse(raw);
  const now = new Date();
  const values = { ...input, ratePct: String(input.ratePct), confirmedBy: userId, confirmedAt: now, updatedAt: now };
  if (id) {
    const [before] = await db().select().from(schema.withholdingTaxCodes).where(eq(schema.withholdingTaxCodes.id, id)).limit(1);
    if (!before) throw new WithholdingError("Withholding tax code not found");
    const [clash] = await db().select({ id: schema.withholdingTaxCodes.id }).from(schema.withholdingTaxCodes).where(and(eq(schema.withholdingTaxCodes.code, input.code), ne(schema.withholdingTaxCodes.id, id))).limit(1);
    if (clash) throw new WithholdingError(`Code ${input.code} is already used`);
    const [row] = await db().update(schema.withholdingTaxCodes).set(values).where(eq(schema.withholdingTaxCodes.id, id)).returning();
    await audit({ userId, action: "accounting.wht_code.update", entityType: "withholding_tax_code", entityId: id, summary: `${row.code} ${row.ratePct}% (${row.form})`, before, after: row });
    return row;
  }
  const [exists] = await db().select({ id: schema.withholdingTaxCodes.id }).from(schema.withholdingTaxCodes).where(eq(schema.withholdingTaxCodes.code, input.code)).limit(1);
  if (exists) throw new WithholdingError(`Code ${input.code} already exists; change it instead`);
  const [row] = await db().insert(schema.withholdingTaxCodes).values(values).returning();
  await audit({ userId, action: "accounting.wht_code.create", entityType: "withholding_tax_code", entityId: row.id, summary: `${row.code} ${row.ratePct}% (${row.form})`, after: row });
  return row;
}

/* ───────────────────────────── On supplier invoices ───────────────────────────── */

/** One month after a date: the same day of the next month, or its last day when that month is shorter. */
export function oneMonthAfter(date: string): string {
  const [y, m, d] = date.split("-").map(Number);
  const ny = m === 12 ? y + 1 : y;
  const nm = m === 12 ? 1 : m + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

export const withholdingLineInput = z.object({
  codeId: z.string().uuid("Choose the withholding tax code"),
  baseMyr: z.coerce.number().gt(0, "Enter the ringgit the rate applies to"),
  /** A rate other than the code's, e.g. under a double tax agreement. Needs rateNote. */
  ratePct: z.coerce.number().min(0).max(100).nullish(),
  rateNote: z.string().trim().max(500).nullish(),
});
export type WithholdingLineInput = z.input<typeof withholdingLineInput>;

/** Replaces the withholding lines of a draft supplier invoice (an empty list removes them). */
export async function setInvoiceWithholdings(userId: string, invoiceId: string, raw: unknown[]) {
  const lines = z.array(withholdingLineInput).max(10).parse(raw);
  return db().transaction(async (tx) => {
    const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, invoiceId)).for("update").limit(1);
    if (!inv) throw new WithholdingError("Supplier invoice not found");
    if (inv.status !== "draft") throw new WithholdingError(`Invoice ${inv.internalNo} is ${inv.status}; withholding tax is entered before the invoice is posted`);
    const codeIds = [...new Set(lines.map((l) => l.codeId))];
    if (codeIds.length !== lines.length) throw new WithholdingError("A code appears more than once");
    const codes = codeIds.length ? await tx.select().from(schema.withholdingTaxCodes).where(inArray(schema.withholdingTaxCodes.id, codeIds)) : [];
    const totalSen = toSen(inv.totalMyr);
    const rows = lines.map((l) => {
      const code = codes.find((c) => c.id === l.codeId);
      if (!code) throw new WithholdingError("Withholding tax code not found");
      if (!code.active) throw new WithholdingError(`Code ${code.code} is no longer in use`);
      const codeRate = Number(code.ratePct);
      const rate = l.ratePct ?? codeRate;
      const note = l.rateNote?.trim() || null;
      if (rate !== codeRate && (!note || note.length < 5)) throw new WithholdingError(`Say why ${code.code} is withheld at ${rate}% instead of ${codeRate}% (for example the double tax agreement and the certificate of residence held)`);
      const baseSen = toSen(l.baseMyr);
      if (baseSen > totalSen) throw new WithholdingError(`The amount ${code.code} applies to (RM ${fromSen(baseSen)}) is more than the invoice's RM ${inv.totalMyr}`);
      const amountSen = Math.round((baseSen * rate) / 100);
      return { supplierInvoiceId: inv.id, codeId: code.id, code: code.code, section: code.section, form: code.form, baseMyr: fromSen(baseSen), ratePct: String(rate), amountMyr: fromSen(amountSen), rateNote: note };
    });
    const withheldSen = rows.reduce((a, r) => a + toSen(r.amountMyr), 0);
    if (rows.length && withheldSen >= totalSen) throw new WithholdingError("The tax withheld cannot be the whole invoice");
    const before = await tx.select().from(schema.supplierInvoiceWithholdings).where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, inv.id));
    await tx.delete(schema.supplierInvoiceWithholdings).where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, inv.id));
    if (rows.length) await tx.insert(schema.supplierInvoiceWithholdings).values(rows);
    await audit(
      {
        userId,
        action: "purchasing.invoice.withholding",
        entityType: "supplier_invoice",
        entityId: inv.id,
        summary: rows.length ? `${inv.internalNo}: ${rows.map((r) => `${r.code} ${r.ratePct}% on RM ${r.baseMyr} = RM ${r.amountMyr}`).join("; ")}` : `${inv.internalNo}: withholding tax removed`,
        before: before.map((b) => ({ code: b.code, baseMyr: b.baseMyr, ratePct: b.ratePct, amountMyr: b.amountMyr })),
        after: rows.map((r) => ({ code: r.code, baseMyr: r.baseMyr, ratePct: r.ratePct, amountMyr: r.amountMyr })),
      },
      tx,
    );
    return { withheld: fromSen(withheldSen), payable: fromSen(totalSen - withheldSen) };
  });
}

export async function invoiceWithholdings(invoiceId: string, tx: DbOrTx = db()) {
  return tx
    .select({ w: schema.supplierInvoiceWithholdings, remittanceNo: schema.withholdingRemittances.remittanceNo, remittanceDate: schema.withholdingRemittances.paymentDate })
    .from(schema.supplierInvoiceWithholdings)
    .leftJoin(schema.withholdingRemittances, eq(schema.withholdingRemittances.id, schema.supplierInvoiceWithholdings.remittanceId))
    .where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, invoiceId))
    .orderBy(asc(schema.supplierInvoiceWithholdings.code));
}

/**
 * Called when a supplier invoice is posted: deducts its withholding tax from what the supplier is owed. Returns the
 * ringgit withheld (0 when the invoice has none).
 */
export async function postInvoiceWithholdingTx(tx: Tx, inv: InvoiceRow, userId: string): Promise<Sen> {
  const lines = await tx.select().from(schema.supplierInvoiceWithholdings).where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, inv.id));
  if (!lines.length) return 0;
  const withheldSen = lines.reduce((a, l) => a + toSen(l.amountMyr), 0);
  if (withheldSen >= toSen(inv.totalMyr)) throw new WithholdingError("The tax withheld cannot be the whole invoice");
  if (withheldSen > 0) {
    await postEntry(tx, {
      date: inv.invoiceDate,
      description: `Withholding tax on ${inv.supplierInvoiceNo} (${inv.internalNo}): ${lines.map((l) => `${l.code} ${Number(l.ratePct)}%`).join(", ")}`,
      sourceType: "supplier_invoice",
      sourceId: inv.id,
      sourceEvent: "withholding",
      lines: [
        { account: ACC.payable, debit: withheldSen, supplierId: inv.supplierId, description: "Withheld from the supplier's payment" },
        { account: ACC.withholdingPayable, credit: withheldSen, supplierId: inv.supplierId, description: lines.map((l) => `${l.code} on RM ${l.baseMyr}`).join("; ") },
      ],
      userId,
    });
  }
  await tx
    .update(schema.supplierInvoiceWithholdings)
    .set({ creditedOn: inv.invoiceDate, dueOn: oneMonthAfter(inv.invoiceDate) })
    .where(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, inv.id));
  return withheldSen;
}

/** Called when a supplier invoice is voided: refused once its tax has been remitted; otherwise reverses it. */
export async function voidInvoiceWithholdingTx(tx: Tx, inv: InvoiceRow, userId: string, date: string, reason: string) {
  const [remitted] = await tx
    .select({ no: schema.withholdingRemittances.remittanceNo })
    .from(schema.supplierInvoiceWithholdings)
    .innerJoin(schema.withholdingRemittances, eq(schema.withholdingRemittances.id, schema.supplierInvoiceWithholdings.remittanceId))
    .where(and(eq(schema.supplierInvoiceWithholdings.supplierInvoiceId, inv.id), eq(schema.withholdingRemittances.status, "posted")))
    .limit(1);
  if (remitted) throw new WithholdingError(`The tax withheld on this invoice was remitted to LHDN in ${remitted.no}; void that remittance first, or ask LHDN for a refund`);
  const [je] = await tx
    .select({ id: schema.journalEntries.id })
    .from(schema.journalEntries)
    .where(and(eq(schema.journalEntries.sourceType, "supplier_invoice"), eq(schema.journalEntries.sourceId, inv.id), eq(schema.journalEntries.sourceEvent, "withholding"), eq(schema.journalEntries.status, "posted")))
    .limit(1);
  if (je) await reverseEntry(tx, je.id, date, userId, reason);
}

/* ───────────────────────────── Owed to LHDN ───────────────────────────── */

export type OutstandingLine = {
  id: string;
  form: string;
  code: string;
  section: string;
  supplierId: string;
  supplier: string;
  country: string | null;
  supplierTin: string | null;
  invoiceId: string;
  internalNo: string;
  supplierInvoiceNo: string;
  invoiceDate: string;
  currency: string;
  invoiceTotal: string;
  baseMyr: string;
  ratePct: string;
  amountMyr: string;
  rateNote: string | null;
  creditedOn: string;
  dueOn: string;
  overdue: boolean;
};

/** Tax withheld on posted invoices and not yet remitted, oldest deadline first. */
export async function withholdingOutstanding(today = localDate()): Promise<OutstandingLine[]> {
  const rows = await db()
    .select({ w: schema.supplierInvoiceWithholdings, i: schema.supplierInvoices, s: { id: schema.suppliers.id, name: schema.suppliers.name, country: schema.suppliers.country, taxId: schema.suppliers.taxId } })
    .from(schema.supplierInvoiceWithholdings)
    .innerJoin(schema.supplierInvoices, eq(schema.supplierInvoices.id, schema.supplierInvoiceWithholdings.supplierInvoiceId))
    .innerJoin(schema.suppliers, eq(schema.suppliers.id, schema.supplierInvoices.supplierId))
    .where(and(isNotNull(schema.supplierInvoiceWithholdings.creditedOn), isNull(schema.supplierInvoiceWithholdings.remittanceId), ne(schema.supplierInvoices.status, "void")))
    .orderBy(asc(schema.supplierInvoiceWithholdings.dueOn), asc(schema.supplierInvoices.internalNo), asc(schema.supplierInvoiceWithholdings.code));
  return rows
    .filter((r) => toSen(r.w.amountMyr) > 0)
    .map(({ w, i, s }) => ({
      id: w.id,
      form: w.form,
      code: w.code,
      section: w.section,
      supplierId: s.id,
      supplier: s.name,
      country: s.country,
      supplierTin: s.taxId,
      invoiceId: i.id,
      internalNo: i.internalNo,
      supplierInvoiceNo: i.supplierInvoiceNo,
      invoiceDate: i.invoiceDate,
      currency: i.currency,
      invoiceTotal: i.total,
      baseMyr: w.baseMyr,
      ratePct: w.ratePct,
      amountMyr: w.amountMyr,
      rateNote: w.rateNote,
      creditedOn: w.creditedOn!,
      dueOn: w.dueOn!,
      overdue: w.dueOn! < today,
    }));
}

export const remittanceInput = z.object({
  lineIds: z.array(z.string().uuid()).min(1, "Choose the withholding tax to remit"),
  paymentDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Enter the date it was paid to LHDN"),
  bankAccountId: z.string().uuid("Choose the bank account it was paid from"),
  reference: z.string().trim().max(120).nullish(),
  note: z.string().trim().max(500).nullish(),
});

/** Records tax paid to LHDN on one form: Dr 2390, Cr the bank. */
export async function recordRemittance(userId: string, raw: unknown) {
  const input = remittanceInput.parse(raw);
  return db().transaction(async (tx) => {
    const ids = [...new Set(input.lineIds)];
    const lines = await tx.select().from(schema.supplierInvoiceWithholdings).where(inArray(schema.supplierInvoiceWithholdings.id, ids)).for("update");
    if (lines.length !== ids.length) throw new WithholdingError("Some of the withholding tax was not found");
    const invoices = await tx.select({ id: schema.supplierInvoices.id, status: schema.supplierInvoices.status, no: schema.supplierInvoices.internalNo }).from(schema.supplierInvoices).where(inArray(schema.supplierInvoices.id, [...new Set(lines.map((l) => l.supplierInvoiceId))]));
    for (const l of lines) {
      const inv = invoices.find((i) => i.id === l.supplierInvoiceId)!;
      if (!l.creditedOn || inv.status === "draft") throw new WithholdingError(`Invoice ${inv.no} is not posted`);
      if (inv.status === "void") throw new WithholdingError(`Invoice ${inv.no} is void`);
      if (l.remittanceId) throw new WithholdingError(`${l.code} on ${inv.no} has already been remitted`);
      if (input.paymentDate < l.creditedOn) throw new WithholdingError(`The payment to LHDN cannot be dated before ${inv.no} (${l.creditedOn})`);
    }
    const forms = [...new Set(lines.map((l) => l.form))];
    if (forms.length > 1) throw new WithholdingError(`Each form is paid separately; these are on ${forms.join(" and ")}`);
    const amountSen = lines.reduce((a, l) => a + toSen(l.amountMyr), 0);
    if (amountSen <= 0) throw new WithholdingError("Nothing to remit");
    const [bank] = await tx
      .select({ id: schema.bankAccounts.id, code: schema.accounts.code, name: schema.bankAccounts.name })
      .from(schema.bankAccounts)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
      .where(eq(schema.bankAccounts.id, input.bankAccountId))
      .limit(1);
    if (!bank) throw new WithholdingError("Bank account not found");
    const remittanceNo = await nextNumber(tx, "WHT");
    const [rem] = await tx
      .insert(schema.withholdingRemittances)
      .values({ remittanceNo, form: forms[0], paymentDate: input.paymentDate, bankAccountId: bank.id, amountMyr: fromSen(amountSen), reference: input.reference || null, note: input.note || null, createdBy: userId })
      .returning();
    await tx.update(schema.supplierInvoiceWithholdings).set({ remittanceId: rem.id }).where(inArray(schema.supplierInvoiceWithholdings.id, ids));
    const je = await postEntry(tx, {
      date: input.paymentDate,
      description: `Withholding tax paid to LHDN, ${forms[0]} (${remittanceNo})${input.reference ? `, ref ${input.reference}` : ""}`,
      sourceType: "withholding_remittance",
      sourceId: rem.id,
      lines: [
        { account: ACC.withholdingPayable, debit: amountSen, description: `${lines.length} item(s) on ${forms[0]}` },
        { account: bank.code, credit: amountSen },
      ],
      userId,
    });
    await recordDirectVoucher(tx, {
      kind: "withholding",
      payee: "LHDN (withholding tax)",
      description: `Withholding tax ${forms[0]} (${remittanceNo})`,
      amountSen,
      bankAccountId: bank.id,
      paidDate: input.paymentDate,
      bankReference: input.reference || null,
      journalEntryId: je?.id ?? null,
      sourceType: "withholding_remittance",
      sourceId: rem.id,
      userId,
    });
    const late = lines.filter((l) => l.dueOn && input.paymentDate > l.dueOn);
    await audit({ userId, action: "accounting.wht.remit", entityType: "withholding_remittance", entityId: rem.id, summary: `${remittanceNo} ${forms[0]} RM ${fromSen(amountSen)} from ${bank.name}${late.length ? ` (${late.length} late)` : ""}` }, tx);
    return { remittance: rem, late: late.map((l) => ({ code: l.code, dueOn: l.dueOn!, amountMyr: l.amountMyr })) };
  });
}

/** Voids a remittance recorded in error; the tax is owed again. Refused once it is matched to a bank statement line. */
export async function voidRemittance(userId: string, id: string, reason: string) {
  if (!reason?.trim()) throw new WithholdingError("Give a reason for voiding the remittance");
  return db().transaction(async (tx) => {
    const [rem] = await tx.select().from(schema.withholdingRemittances).where(eq(schema.withholdingRemittances.id, id)).for("update").limit(1);
    if (!rem) throw new WithholdingError("Remittance not found");
    if (rem.status === "void") throw new WithholdingError(`${rem.remittanceNo} is already void`);
    const [je] = await tx
      .select({ id: schema.journalEntries.id })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "withholding_remittance"), eq(schema.journalEntries.sourceId, rem.id), eq(schema.journalEntries.sourceEvent, "main"), eq(schema.journalEntries.status, "posted")))
      .limit(1);
    if (je) {
      const matched = await tx.execute<{ id: string }>(sql`
        SELECT s.id FROM bank_statement_lines s JOIN journal_lines l ON l.id = s.matched_journal_line_id WHERE l.journal_entry_id = ${je.id} LIMIT 1`);
      if (matched.rows.length) throw new WithholdingError(`${rem.remittanceNo} is matched to a bank statement line, so the money has left the bank. Unmatch it first if the match is wrong.`);
      const today = localDate();
      await reverseEntry(tx, je.id, today < rem.paymentDate ? rem.paymentDate : today, userId, `Remittance ${rem.remittanceNo} voided: ${reason.trim()}`);
    }
    await tx.update(schema.supplierInvoiceWithholdings).set({ remittanceId: null }).where(eq(schema.supplierInvoiceWithholdings.remittanceId, rem.id));
    await tx.update(schema.withholdingRemittances).set({ status: "void", voidedAt: new Date(), voidedBy: userId, voidReason: reason.trim() }).where(eq(schema.withholdingRemittances.id, rem.id));
    await audit({ userId, action: "accounting.wht.remit_void", entityType: "withholding_remittance", entityId: rem.id, summary: `${rem.remittanceNo} RM ${rem.amountMyr}: ${reason.trim()}` }, tx);
    return { remittanceNo: rem.remittanceNo };
  });
}

export async function listRemittances(limit = 100) {
  const rows = await db()
    .select({ r: schema.withholdingRemittances, bank: schema.bankAccounts.name, items: sql<number>`(SELECT COUNT(*) FROM supplier_invoice_withholdings w WHERE w.remittance_id = ${schema.withholdingRemittances.id})::int` })
    .from(schema.withholdingRemittances)
    .innerJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.withholdingRemittances.bankAccountId))
    .orderBy(desc(schema.withholdingRemittances.paymentDate), desc(schema.withholdingRemittances.createdAt))
    .limit(limit);
  return rows;
}

export async function remittanceLines(remittanceId: string) {
  return db()
    .select({ w: schema.supplierInvoiceWithholdings, internalNo: schema.supplierInvoices.internalNo, supplierInvoiceNo: schema.supplierInvoices.supplierInvoiceNo, supplier: schema.suppliers.name, country: schema.suppliers.country, supplierTin: schema.suppliers.taxId })
    .from(schema.supplierInvoiceWithholdings)
    .innerJoin(schema.supplierInvoices, eq(schema.supplierInvoices.id, schema.supplierInvoiceWithholdings.supplierInvoiceId))
    .innerJoin(schema.suppliers, eq(schema.suppliers.id, schema.supplierInvoices.supplierId))
    .where(eq(schema.supplierInvoiceWithholdings.remittanceId, remittanceId))
    .orderBy(asc(schema.supplierInvoices.internalNo));
}

/**
 * The details each form asks for, per payee and payment: for filling CP37 / CP37A / CP37D in e-WHT (MyTax) or on
 * paper. Unremitted items, or one remittance's items.
 */
export async function withholdingScheduleDoc(opts: { remittanceId?: string } = {}): Promise<ReportDoc> {
  type Row = Record<string, unknown>;
  let rows: Row[];
  let subtitle: string;
  if (opts.remittanceId) {
    const [rem] = await db().select().from(schema.withholdingRemittances).where(eq(schema.withholdingRemittances.id, opts.remittanceId)).limit(1);
    if (!rem) throw new WithholdingError("Remittance not found");
    const lines = await remittanceLines(rem.id);
    subtitle = `${rem.remittanceNo} · ${rem.form} · paid ${rem.paymentDate}${rem.reference ? ` · ref ${rem.reference}` : ""}${rem.status === "void" ? " · VOID" : ""}`;
    rows = lines.map((l) => ({ form: l.w.form, code: l.w.code, section: l.w.section, supplier: l.supplier, country: l.country, tin: l.supplierTin, invoice: `${l.supplierInvoiceNo} (${l.internalNo})`, creditedOn: l.w.creditedOn, dueOn: l.w.dueOn, base: l.w.baseMyr, rate: Number(l.w.ratePct) / 100, amount: l.w.amountMyr, note: l.w.rateNote }));
  } else {
    const open = await withholdingOutstanding();
    subtitle = `Withheld and not yet paid to LHDN, as at ${localDate()}`;
    rows = open.map((l) => ({ form: l.form, code: l.code, section: l.section, supplier: l.supplier, country: l.country, tin: l.supplierTin, invoice: `${l.supplierInvoiceNo} (${l.internalNo})`, creditedOn: l.creditedOn, dueOn: l.dueOn, base: l.baseMyr, rate: Number(l.ratePct) / 100, amount: l.amountMyr, note: [l.overdue ? "LATE" : null, l.rateNote].filter(Boolean).join(" · ") || null }));
  }
  const forms = [...new Set(rows.map((r) => String(r.form)))].sort();
  const total = rows.reduce((a: number, r) => a + toSen(r.amount as string), 0);
  return {
    title: "Withholding tax schedule",
    subtitle,
    meta: [
      { label: "Items", value: String(rows.length) },
      { label: "Forms", value: forms.join(", ") || "—" },
    ],
    kpis: [{ label: "Tax withheld", value: total / 100, format: "money" }],
    sheets: (forms.length ? forms : ["—"]).map((form) => ({
      name: form,
      columns: [
        { key: "code", label: "Code" },
        { key: "section", label: "Section" },
        { key: "supplier", label: "Payee" },
        { key: "country", label: "Country" },
        { key: "tin", label: "Payee TIN" },
        { key: "invoice", label: "Invoice" },
        { key: "creditedOn", label: "Paid or credited", format: "date" as const },
        { key: "dueOn", label: "Due to LHDN", format: "date" as const },
        { key: "base", label: "Amount subject to tax", format: "money" as const },
        { key: "rate", label: "Rate", format: "percent" as const },
        { key: "amount", label: "Tax withheld", format: "money" as const },
        { key: "note", label: "Note" },
      ],
      rows: rows.filter((r) => r.form === form),
    })),
    notes: [
      "Tax is withheld when the invoice is posted, the date the amount is credited to the payee; LHDN's deadline is one month after paying or crediting, whichever is earlier.",
      "LHDN adds 10% of any amount paid late. The ERP flags late items but does not compute or post the increase.",
      "Amounts are in ringgit at the invoice's exchange rate. Check each payee's details against the form before filing.",
    ],
  };
}

/** Totals for the accounting overview: owed, overdue, and the next deadline. */
export async function withholdingSummary(today = localDate()) {
  const open = await withholdingOutstanding(today);
  const owed = open.reduce((a, l) => a + toSen(l.amountMyr), 0);
  const overdue = open.filter((l) => l.overdue).reduce((a, l) => a + toSen(l.amountMyr), 0);
  return { owed: fromSen(owed), overdue: fromSen(overdue), items: open.length, nextDue: open.find((l) => !l.overdue)?.dueOn ?? null };
}
