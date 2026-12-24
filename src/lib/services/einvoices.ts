/**
 * LHDN e-Invoices prepared from the ERP's records.
 *
 * Sources and document kinds:
 *  - Shopify orders whose buyer did not ask for an e-Invoice → one consolidated invoice per month (buyer
 *    "General Public", EI00000000010, classification 004), one line per order, as in LHDN's consolidated sample.
 *  - Their refunds → one consolidated refund note per month, referring to the consolidated invoices of the
 *    months the orders were in.
 *  - An order whose buyer asked for an e-Invoice (the customer's TIN and e-Invoice details are recorded) →
 *    an individual invoice; each of its refunds → a refund note referring to it (switchable to a credit note
 *    when no money went back, e.g. a refund to store credit).
 *  - Supplier invoices from a supplier marked for self-billing (e.g. a foreign service provider) → a
 *    self-billed invoice; their supplier credit notes → self-billed credit notes.
 *
 * Amounts come from the same fields the ledger posts, so each document reconciles with the books. Anything the
 * ERP does not know is left blank and reported by validation; a document with errors stays a draft and cannot
 * be submitted. Preparing again rebuilds a draft from the current records; a submitted document never changes.
 */
import { and, asc, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { audit } from "@/lib/audit";
import { addDays, BUSINESS_TZ, localDate, periodBounds } from "@/lib/dates";
import { DomainError } from "@/lib/errors";
import { toSen } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import { isNote, isSelfBilled, KIND_LABELS, originalKindFor, type EinvoiceKind } from "@/lib/einvoice/codes";
import { computeTotals, documentSchema, lineSchema, makeLine, type EinvoiceDocument, type EinvoiceLine } from "@/lib/einvoice/model";
import { companyParty, customerParty, generalPublicBuyer, supplierParty } from "@/lib/einvoice/parties";
import { openProfile, sealProfile } from "@/lib/einvoice/profile-store";
import { issueStamp, serialiseUbl, toUbl } from "@/lib/einvoice/ubl";
import type { EinvoiceProfile } from "@/lib/einvoice/parties";
import { hasErrors, validateDocument, type Issue } from "@/lib/einvoice/validate";

export class EinvoiceError extends DomainError {}

/** Lines per consolidated document before orders are grouped by day, to stay well inside LHDN's 300 KB per document. */
const MAX_RECEIPT_LINES = 250;
const LOCKED: ReadonlySet<string> = new Set(["submitted", "valid", "cancelled", "rejection_requested"]);

const monthBounds = (year: number, month: number) => {
  const start = `${year}-${String(month).padStart(2, "0")}-01`;
  const end = addDays(month === 12 ? `${year + 1}-01-01` : `${year}-${String(month + 1).padStart(2, "0")}-01`, -1);
  return { start, end, ...periodBounds({ start, end }), ym: `${year}${String(month).padStart(2, "0")}` };
};
const orderRef = (orderNumber: string) => orderNumber.replace(/^#/, "").trim();

async function baseParties() {
  const [company, einvoice, accounting] = await Promise.all([getSettings("company"), getSettings("einvoice"), getSettings("accounting")]);
  return { company: companyParty(company, einvoice), version: einvoice.documentVersion, einvoice, sstRegistered: accounting.sstRegistered };
}

/** Tax type for an amount Shopify charged: 06 when no tax, 01 sales tax only for an SST-registered business. */
function taxTypeFor(taxSen: number, sstRegistered: boolean) {
  if (taxSen === 0) return "06";
  return sstRegistered ? "01" : "";
}

type Saved = typeof schema.einvoiceDocuments.$inferSelect;

/** Validates and stores a document: ready when it has no errors, otherwise draft. Refuses to touch one MyInvois has. */
async function saveDocument(
  userId: string,
  input: {
    doc: EinvoiceDocument;
    sourceType: (typeof schema.einvoiceDocuments.$inferInsert)["sourceType"];
    sourceId: string;
    isConsolidated?: boolean;
    periodStart?: string | null;
    periodEnd?: string | null;
    originalDocumentId?: string | null;
    extraIssues?: Issue[];
    summary: string;
  },
): Promise<Saved> {
  const doc = documentSchema.parse(input.doc);
  const issues = [...validateDocument(doc), ...(input.extraIssues ?? [])];
  const status = hasErrors(issues) ? "draft" : "ready";
  const totals = computeTotals(doc);
  const [existing] = await db()
    .select()
    .from(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.documentType, doc.kind), eq(schema.einvoiceDocuments.sourceType, input.sourceType), eq(schema.einvoiceDocuments.sourceId, input.sourceId)))
    .limit(1);
  if (existing && LOCKED.has(existing.status)) {
    throw new EinvoiceError(`${KIND_LABELS[doc.kind]} ${existing.codeNumber} is already in MyInvois (${existing.status}); it cannot be prepared again`);
  }
  const values = {
    documentType: doc.kind,
    isConsolidated: input.isConsolidated ?? false,
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    codeNumber: doc.codeNumber,
    periodStart: input.periodStart ?? null,
    periodEnd: input.periodEnd ?? null,
    payload: doc,
    issues,
    currency: doc.currency,
    totalPayable: (totals.payableSen / 100).toFixed(2),
    status,
    originalDocumentId: input.originalDocumentId ?? null,
    error: null,
    updatedAt: new Date(),
  } as const;
  const [row] = existing
    ? await db().update(schema.einvoiceDocuments).set(values).where(eq(schema.einvoiceDocuments.id, existing.id)).returning()
    : await db().insert(schema.einvoiceDocuments).values({ ...values, createdBy: userId }).returning();
  await audit({ userId, action: "einvoice.prepare", entityType: "einvoice_document", entityId: row.id, summary: `${input.summary}: ${status}${issues.length ? `, ${issues.filter((i) => i.level === "error").length} error(s)` : ""}` });
  return row;
}

/* ───────────────────────── Shopify orders: consolidated ───────────────────────── */

type OrderRow = { id: string; order_number: string; processed_at: string; net_sales: string; shipping_income: string; total_tax: string; gift_card_sales: string; tax_rate: string | null };

async function consolidatedOrders(from: Date, to: Date) {
  return (
    await db().execute(sql`
      SELECT o.id, o.order_number, o.processed_at, o.net_sales, o.shipping_income, o.total_tax, o.gift_card_sales,
             (SELECT CASE WHEN COUNT(DISTINCT t.rate) = 1 THEN MIN(t.rate)::text END FROM order_tax_lines t WHERE t.order_id = o.id) AS tax_rate
      FROM orders o
      WHERE o.processed_at >= ${from} AND o.processed_at < ${to} AND NOT o.is_excluded
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = 'order' AND d.source_id = o.id::text AND d.document_type = 'invoice')
      ORDER BY o.processed_at, o.order_number
    `)
  ).rows as OrderRow[];
}

function taxRatePct(rate: string | null): number | null {
  if (rate === null) return null;
  const r = Number(rate);
  return r <= 1 ? Math.round(r * 10000) / 100 : r;
}

/** The monthly consolidated e-Invoice for Shopify orders whose buyer did not ask for an individual e-Invoice. */
export async function prepareConsolidatedInvoice(userId: string, year: number, month: number) {
  const m = monthBounds(year, month);
  if (m.end >= localDate()) throw new EinvoiceError("A month's consolidated e-Invoice can be prepared once the month has ended");
  const orders = await consolidatedOrders(m.from, m.to);
  if (!orders.length) throw new EinvoiceError("No orders in that month need a consolidated e-Invoice");
  const { company, version, sstRegistered } = await baseParties();
  const extra: Issue[] = [];
  let lines: EinvoiceLine[];
  const line = (description: string, rows: OrderRow[]) => {
    const excl = rows.reduce((a, o) => a + toSen(o.net_sales) + toSen(o.shipping_income), 0);
    const tax = rows.reduce((a, o) => a + toSen(o.total_tax), 0);
    const rates = new Set(rows.map((o) => o.tax_rate));
    return makeLine({
      classifications: ["004"],
      description,
      quantity: 1,
      subtotalSen: excl,
      taxType: taxTypeFor(tax, sstRegistered),
      taxRatePct: tax && rates.size === 1 ? taxRatePct(rows[0].tax_rate) : tax ? null : 0,
      taxSen: tax,
      source: rows.map((o) => o.id).join(","),
    });
  };
  if (orders.length <= MAX_RECEIPT_LINES) {
    lines = orders.map((o) => line(`Receipt ${o.order_number}`, [o]));
  } else {
    const byDay = new Map<string, OrderRow[]>();
    for (const o of orders) {
      const d = localDate(new Date(o.processed_at));
      byDay.set(d, [...(byDay.get(d) ?? []), o]);
    }
    lines = [...byDay.entries()].map(([d, rows]) => line(`Receipts ${rows[0].order_number} – ${rows[rows.length - 1].order_number} (${rows.length} orders, ${d})`, rows));
  }
  if (lines.some((l) => l.taxType === "")) extra.push({ level: "error", field: "lines", message: "Shopify charged tax on some orders but the business is not marked SST-registered in Settings → Business rules" });
  const giftCards = orders.reduce((a, o) => a + toSen(o.gift_card_sales), 0);
  if (giftCards) extra.push({ level: "warning", field: "lines", message: `Gift cards sold (RM ${(giftCards / 100).toFixed(2)}) are not included: they are a liability until spent. Confirm their e-Invoice treatment with your tax agent.` });
  const doc = documentSchema.parse({
    kind: "invoice",
    version,
    codeNumber: `CON-${m.ym}`,
    billingPeriod: { start: m.start, end: m.end, frequency: "Monthly" },
    supplier: company,
    buyer: generalPublicBuyer(),
    lines,
  });
  return saveDocument(userId, { doc, sourceType: "month", sourceId: `${year}-${String(month).padStart(2, "0")}`, isConsolidated: true, periodStart: m.start, periodEnd: m.end, extraIssues: extra, summary: `Consolidated invoice ${m.ym}, ${orders.length} orders` });
}

/** The monthly consolidated refund note for refunds of orders that were in consolidated e-Invoices. */
export async function prepareConsolidatedRefundNote(userId: string, year: number, month: number) {
  const m = monthBounds(year, month);
  if (m.end >= localDate()) throw new EinvoiceError("A month's consolidated refund note can be prepared once the month has ended");
  const refunds = (
    await db().execute(sql`
      SELECT r.id, r.refunded_at, r.returns_amount, r.shipping_refunded, r.tax_refunded, o.order_number, o.processed_at
      FROM order_refunds r JOIN orders o ON o.id = r.order_id
      WHERE r.refunded_at >= ${m.from} AND r.refunded_at < ${m.to} AND NOT o.is_excluded
        AND (r.returns_amount + r.shipping_refunded + r.tax_refunded) > 0
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = 'order' AND d.source_id = o.id::text AND d.document_type = 'invoice')
      ORDER BY r.refunded_at
    `)
  ).rows as { id: string; refunded_at: string; returns_amount: string; shipping_refunded: string; tax_refunded: string; order_number: string; processed_at: string }[];
  if (!refunds.length) throw new EinvoiceError("No refunds in that month need a consolidated refund note");
  const { company, version, sstRegistered } = await baseParties();
  const extra: Issue[] = [];

  // The consolidated invoices of the months the refunded orders were sold in.
  const months = [...new Set(refunds.map((r) => localDate(new Date(r.processed_at)).slice(0, 7)))];
  const originals = await db()
    .select()
    .from(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.sourceType, "month"), eq(schema.einvoiceDocuments.documentType, "invoice"), inArray(schema.einvoiceDocuments.sourceId, months)));
  const references = [];
  for (const ym of months) {
    const o = originals.find((d) => d.sourceId === ym);
    if (o?.status === "valid" && o.externalUuid && o.codeNumber) references.push({ uuid: o.externalUuid, codeNumber: o.codeNumber });
    else extra.push({ level: "error", field: "references", message: `The consolidated e-Invoice for ${ym} ${o ? `is ${o.status}` : "has not been prepared"}; it must be valid in MyInvois before its refunds can be noted` });
  }

  const lines = refunds.map((r) => {
    const tax = toSen(r.tax_refunded);
    return makeLine({
      classifications: ["004"],
      description: `Refund for receipt ${r.order_number}`,
      quantity: 1,
      subtotalSen: toSen(r.returns_amount) + toSen(r.shipping_refunded),
      taxType: taxTypeFor(tax, sstRegistered),
      taxSen: tax,
      taxRatePct: tax ? null : 0,
      source: r.id,
    });
  });
  extra.push({ level: "warning", field: "kind", message: "A consolidated refund note covers refunds of orders sold under consolidated e-Invoices. Confirm this treatment with your tax agent before the first submission." });
  const doc = documentSchema.parse({
    kind: "refund_note",
    version,
    codeNumber: `CRN-${m.ym}`,
    billingPeriod: { start: m.start, end: m.end, frequency: "Monthly" },
    supplier: company,
    buyer: generalPublicBuyer(),
    lines,
    references: references.length ? references : [],
  });
  return saveDocument(userId, { doc, sourceType: "refund_month", sourceId: `${year}-${String(month).padStart(2, "0")}`, isConsolidated: true, periodStart: m.start, periodEnd: m.end, extraIssues: extra, summary: `Consolidated refund note ${m.ym}, ${refunds.length} refunds` });
}

/* ───────────────────────── Shopify orders: individual ───────────────────────── */

/** An individual e-Invoice for an order whose buyer asked for one (their TIN and details are on the customer). */
export async function prepareOrderInvoice(userId: string, orderId: string) {
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, orderId)).limit(1);
  if (!o) throw new EinvoiceError("Order not found");
  if (o.isExcluded) throw new EinvoiceError("Excluded orders (test, or cancelled before payment) do not get e-Invoices");
  const [c] = o.customerId ? await db().select().from(schema.customers).where(eq(schema.customers.id, o.customerId)).limit(1) : [];
  if (!c?.taxId) throw new EinvoiceError("The customer has no TIN recorded. Add the buyer's e-Invoice details on the customer, or leave the order in the month's consolidated e-Invoice.");
  const ym = localDate(o.processedAt).slice(0, 7);
  const [cons] = await db()
    .select({ status: schema.einvoiceDocuments.status, codeNumber: schema.einvoiceDocuments.codeNumber, payload: schema.einvoiceDocuments.payload })
    .from(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.sourceType, "month"), eq(schema.einvoiceDocuments.documentType, "invoice"), eq(schema.einvoiceDocuments.sourceId, ym)))
    .limit(1);
  if (cons && LOCKED.has(cons.status) && JSON.stringify(cons.payload).includes(o.id)) {
    throw new EinvoiceError(`This order is in the consolidated e-Invoice ${cons.codeNumber}, which is already in MyInvois. It cannot also have an individual e-Invoice.`);
  }

  const { company, version, einvoice, sstRegistered } = await baseParties();
  const orderLines = await db()
    .select()
    .from(schema.orderLines)
    .where(and(eq(schema.orderLines.orderId, orderId), sql`${schema.orderLines.quantity} > 0`))
    .orderBy(asc(schema.orderLines.title));
  const classification = einvoice.orderClassification || "022";
  const lines = orderLines.map((l) =>
    makeLine({
      classifications: [classification],
      description: [l.title, l.variantTitle].filter(Boolean).join(" — "),
      quantity: l.quantity,
      subtotalSen: toSen(l.grossAmount),
      discountSen: toSen(l.discountAmount),
      taxType: taxTypeFor(toSen(l.taxAmount), sstRegistered),
      taxSen: toSen(l.taxAmount),
      taxRatePct: toSen(l.taxAmount) ? null : 0,
      source: l.id,
    }),
  );
  const shipping = toSen(o.shippingIncome);
  const shippingTax = toSen(o.totalTax) - orderLines.reduce((a, l) => a + toSen(l.taxAmount), 0);
  if (shipping > 0) {
    lines.push(makeLine({ classifications: [classification], description: "Shipping", quantity: 1, subtotalSen: shipping, taxType: taxTypeFor(shippingTax, sstRegistered), taxSen: Math.max(0, shippingTax), taxRatePct: shippingTax ? null : 0, source: "shipping" }));
  }
  const extra: Issue[] = [];
  if (lines.some((l) => l.taxType === "")) extra.push({ level: "error", field: "lines", message: "Shopify charged tax but the business is not marked SST-registered in Settings → Business rules" });
  if (toSen(o.giftCardSales)) extra.push({ level: "warning", field: "lines", message: "Gift cards sold on this order are not included. Confirm their e-Invoice treatment with your tax agent." });
  const doc = documentSchema.parse({
    kind: "invoice",
    version,
    codeNumber: `INV-${orderRef(o.orderNumber)}`,
    currency: o.currency,
    supplier: company,
    buyer: customerParty({ ...c, einvoiceProfile: openProfile(c.einvoiceProfile) }),
    lines,
    billReference: o.orderNumber,
  });
  if (o.currency !== "MYR") extra.push({ level: "error", field: "exchangeRate", message: `The order is in ${o.currency}; enter the exchange rate to MYR on the draft` });
  const saved = await saveDocument(userId, { doc, sourceType: "order", sourceId: o.id, extraIssues: extra, summary: `Invoice for order ${o.orderNumber}` });
  // A consolidated draft that still lists this order is now out of date.
  if (cons && !LOCKED.has(cons.status) && JSON.stringify(cons.payload).includes(o.id)) {
    await db()
      .update(schema.einvoiceDocuments)
      .set({ status: "draft", issues: [{ level: "error", field: "lines", message: `Order ${o.orderNumber} now has its own e-Invoice. Prepare this consolidated e-Invoice again.` }], updatedAt: new Date() })
      .where(and(eq(schema.einvoiceDocuments.sourceType, "month"), eq(schema.einvoiceDocuments.documentType, "invoice"), eq(schema.einvoiceDocuments.sourceId, ym)));
  }
  return saved;
}

/** A refund note for a refund on an order that has an individual e-Invoice. */
export async function prepareRefundNote(userId: string, refundId: string, kind: "refund_note" | "credit_note" = "refund_note") {
  const [r] = await db().select().from(schema.orderRefunds).where(eq(schema.orderRefunds.id, refundId)).limit(1);
  if (!r) throw new EinvoiceError("Refund not found");
  const [o] = await db().select().from(schema.orders).where(eq(schema.orders.id, r.orderId)).limit(1);
  const [original] = await db()
    .select()
    .from(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.sourceType, "order"), eq(schema.einvoiceDocuments.sourceId, o.id), eq(schema.einvoiceDocuments.documentType, "invoice")))
    .limit(1);
  if (!original) throw new EinvoiceError(`Order ${o.orderNumber} has no individual e-Invoice; its refunds go in the month's consolidated refund note`);
  const money = toSen(r.returnsAmount) + toSen(r.shippingRefunded) + toSen(r.taxRefunded);
  if (money <= 0) throw new EinvoiceError("This refund returned no money for goods or shipping, so it needs no note");
  const base = documentSchema.parse(original.payload);
  const { company, version, sstRegistered } = await baseParties();
  const refundLines = await db()
    .select({ quantity: schema.orderRefundLines.quantity, title: schema.orderLines.title, variantTitle: schema.orderLines.variantTitle })
    .from(schema.orderRefundLines)
    .leftJoin(schema.orderLines, eq(schema.orderLines.id, schema.orderRefundLines.orderLineId))
    .where(eq(schema.orderRefundLines.refundId, refundId));
  const items = refundLines.filter((l) => l.quantity > 0).map((l) => `${[l.title, l.variantTitle].filter(Boolean).join(" — ")} × ${l.quantity}`);
  const classification = base.lines[0]?.classifications[0] ?? "022";
  const tax = toSen(r.taxRefunded);
  const lines: EinvoiceLine[] = [];
  if (toSen(r.returnsAmount) > 0) {
    lines.push(makeLine({ classifications: [classification], description: items.length ? `Refund: ${items.join(", ")}`.slice(0, 300) : "Refund", quantity: 1, subtotalSen: toSen(r.returnsAmount), taxType: taxTypeFor(tax, sstRegistered), taxSen: tax, taxRatePct: tax ? null : 0, source: r.id }));
  }
  if (toSen(r.shippingRefunded) > 0) {
    lines.push(makeLine({ classifications: [classification], description: "Shipping refunded", quantity: 1, subtotalSen: toSen(r.shippingRefunded), taxType: lines.length ? "06" : taxTypeFor(tax, sstRegistered), taxSen: lines.length ? 0 : tax, source: `${r.id}:shipping` }));
  }
  const extra: Issue[] = [];
  if (!(original.status === "valid" && original.externalUuid)) extra.push({ level: "error", field: "references", message: `The original e-Invoice ${original.codeNumber} is ${original.status}; it must be valid in MyInvois first` });
  const sequence = (
    await db()
      .select({ id: schema.orderRefunds.id })
      .from(schema.orderRefunds)
      .where(eq(schema.orderRefunds.orderId, o.id))
      .orderBy(asc(schema.orderRefunds.refundedAt), asc(schema.orderRefunds.id))
  ).findIndex((x) => x.id === r.id);
  const doc = documentSchema.parse({
    kind,
    version,
    codeNumber: `${kind === "credit_note" ? "CN" : "RN"}-${orderRef(o.orderNumber)}-${sequence + 1}`,
    currency: base.currency,
    exchangeRate: base.exchangeRate,
    supplier: company,
    buyer: base.buyer,
    lines,
    references: original.externalUuid && original.codeNumber ? [{ uuid: original.externalUuid, codeNumber: original.codeNumber }] : [],
    billReference: o.orderNumber,
  });
  // A refund note and a credit note for the same refund are alternatives: drop the other draft.
  const other = kind === "credit_note" ? "refund_note" : "credit_note";
  await db()
    .delete(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.sourceType, "refund"), eq(schema.einvoiceDocuments.sourceId, r.id), eq(schema.einvoiceDocuments.documentType, other), inArray(schema.einvoiceDocuments.status, ["draft", "ready"])));
  return saveDocument(userId, { doc, sourceType: "refund", sourceId: r.id, originalDocumentId: original.id, extraIssues: extra, summary: `${KIND_LABELS[kind]} for a refund on ${o.orderNumber}` });
}

/* ───────────────────────── Self-billed ───────────────────────── */

async function selfBilledSupplier(supplierId: string) {
  const [s] = await db().select().from(schema.suppliers).where(eq(schema.suppliers.id, supplierId)).limit(1);
  if (!s) throw new EinvoiceError("Supplier not found");
  if (!s.selfBilledClassification) throw new EinvoiceError(`${s.name} is not marked for self-billing. Set its self-billing classification on the supplier if JAN MAYEN must issue the e-Invoice.`);
  return s;
}

function allocateTax(amounts: number[], taxSen: number) {
  const total = amounts.reduce((a, b) => a + b, 0);
  if (!taxSen || !total) return amounts.map(() => 0);
  const raw = amounts.map((a) => Math.floor((taxSen * a) / total));
  let rest = taxSen - raw.reduce((a, b) => a + b, 0);
  for (let i = 0; rest > 0; i = (i + 1) % raw.length, rest--) raw[i] += 1;
  return raw;
}

/** A self-billed e-Invoice for a supplier invoice from a supplier marked for self-billing. */
export async function prepareSelfBilledInvoice(userId: string, supplierInvoiceId: string) {
  const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, supplierInvoiceId)).limit(1);
  if (!inv) throw new EinvoiceError("Supplier invoice not found");
  if (inv.status === "draft" || inv.status === "void") throw new EinvoiceError("Only a posted supplier invoice can be self-billed");
  const s = await selfBilledSupplier(inv.supplierId);
  const { company, version } = await baseParties();
  const invLines = await db().select().from(schema.supplierInvoiceLines).where(eq(schema.supplierInvoiceLines.supplierInvoiceId, inv.id)).orderBy(asc(schema.supplierInvoiceLines.id));
  const tax = allocateTax(invLines.map((l) => toSen(l.amount)), toSen(inv.taxAmount));
  const lines = invLines.map((l, i) =>
    makeLine({ classifications: [s.selfBilledClassification!], description: l.description, quantity: Number(l.quantity) || 1, subtotalSen: toSen(l.amount), taxType: tax[i] ? "" : "06", taxSen: tax[i], taxRatePct: tax[i] ? null : 0, source: l.id }),
  );
  const extra: Issue[] = [];
  if (s.selfBilledClassification === "034" && !inv.customsFormRef) extra.push({ level: "warning", field: "customsImportRef", message: "Imported goods: enter the Customs Form No. 1 / 9 reference on the supplier invoice" });
  const doc = documentSchema.parse({
    kind: "self_billed_invoice",
    version,
    codeNumber: `SB-${inv.internalNo}`,
    currency: inv.currency,
    exchangeRate: inv.currency === "MYR" ? null : Number(inv.exchangeRate),
    supplier: supplierParty({ ...s, einvoiceProfile: openProfile(s.einvoiceProfile) }),
    buyer: company,
    lines,
    billReference: inv.supplierInvoiceNo,
    customsImportRef: inv.customsFormRef ?? "",
  });
  return saveDocument(userId, { doc, sourceType: "supplier_invoice", sourceId: inv.id, extraIssues: extra, summary: `Self-billed invoice for ${s.name} ${inv.supplierInvoiceNo}` });
}

/** A self-billed credit note for a supplier credit note against a self-billed invoice. */
export async function prepareSelfBilledCreditNote(userId: string, creditNoteId: string) {
  const [cn] = await db().select().from(schema.supplierCreditNotes).where(eq(schema.supplierCreditNotes.id, creditNoteId)).limit(1);
  if (!cn) throw new EinvoiceError("Supplier credit note not found");
  if (cn.status === "draft" || cn.status === "void") throw new EinvoiceError("Only a posted credit note can be self-billed");
  const s = await selfBilledSupplier(cn.supplierId);
  if (!cn.supplierInvoiceId) throw new EinvoiceError("Link the credit note to the supplier invoice it reduces: a self-billed credit note must refer to that invoice's self-billed e-Invoice");
  const [original] = await db()
    .select()
    .from(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.sourceType, "supplier_invoice"), eq(schema.einvoiceDocuments.sourceId, cn.supplierInvoiceId), eq(schema.einvoiceDocuments.documentType, "self_billed_invoice")))
    .limit(1);
  if (!original) throw new EinvoiceError("The supplier invoice this credit note reduces has no self-billed e-Invoice yet");
  const { company, version } = await baseParties();
  const cnLines = await db().select().from(schema.supplierCreditNoteLines).where(eq(schema.supplierCreditNoteLines.creditNoteId, cn.id)).orderBy(asc(schema.supplierCreditNoteLines.id));
  const tax = allocateTax(cnLines.map((l) => toSen(l.amount)), toSen(cn.taxAmount));
  const lines = cnLines.map((l, i) =>
    makeLine({ classifications: [s.selfBilledClassification!], description: l.description, quantity: Number(l.quantity) || 1, subtotalSen: toSen(l.amount), taxType: tax[i] ? "" : "06", taxSen: tax[i], taxRatePct: tax[i] ? null : 0, source: l.id }),
  );
  const extra: Issue[] = [];
  if (!(original.status === "valid" && original.externalUuid)) extra.push({ level: "error", field: "references", message: `The self-billed invoice ${original.codeNumber} is ${original.status}; it must be valid in MyInvois first` });
  const doc = documentSchema.parse({
    kind: "self_billed_credit_note",
    version,
    codeNumber: `SBC-${cn.creditNo}`,
    currency: cn.currency,
    exchangeRate: cn.currency === "MYR" ? null : Number(cn.exchangeRate),
    supplier: supplierParty({ ...s, einvoiceProfile: openProfile(s.einvoiceProfile) }),
    buyer: company,
    lines,
    references: original.externalUuid && original.codeNumber ? [{ uuid: original.externalUuid, codeNumber: original.codeNumber }] : [],
    billReference: cn.supplierCreditNoteNo,
  });
  return saveDocument(userId, { doc, sourceType: "supplier_credit_note", sourceId: cn.id, originalDocumentId: original.id, extraIssues: extra, summary: `Self-billed credit note for ${s.name} ${cn.supplierCreditNoteNo}` });
}

/* ───────────────────────── Editing a draft ───────────────────────── */

export type DraftEdit = {
  lines?: { index: number; classification?: string; description?: string; taxType?: string; taxRatePct?: number | null; exemptionReason?: string }[];
  exchangeRate?: number | null;
  customsImportRef?: string;
  paymentMode?: string;
};

/**
 * Changes what the ERP cannot know on a draft: a line's classification, description, tax type or rate, the
 * exchange rate, the customs form reference or the payment mode. Amounts stay as the books have them.
 */
export async function editDraft(userId: string, id: string, edit: DraftEdit) {
  const [row] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)).limit(1);
  if (!row) throw new EinvoiceError("e-Invoice not found");
  if (!["draft", "ready", "invalid"].includes(row.status)) throw new EinvoiceError(`This e-Invoice is ${row.status}; only a draft, a ready or an invalid document can be changed`);
  const parsed = documentSchema.safeParse(row.payload);
  if (!parsed.success) throw new EinvoiceError("This document was prepared in the earlier format. Prepare it again.");
  const doc = parsed.data;
  for (const e of edit.lines ?? []) {
    const l = doc.lines[e.index];
    if (!l) throw new EinvoiceError(`Line ${e.index + 1} does not exist`);
    doc.lines[e.index] = lineSchema.parse({
      ...l,
      classifications: e.classification ? [e.classification] : l.classifications,
      description: e.description ?? l.description,
      taxType: e.taxType ?? l.taxType,
      taxRatePct: e.taxRatePct === undefined ? l.taxRatePct : e.taxRatePct,
      exemptionReason: e.exemptionReason === undefined ? l.exemptionReason : e.exemptionReason.trim(),
    });
  }
  if (edit.exchangeRate !== undefined) doc.exchangeRate = edit.exchangeRate;
  if (edit.customsImportRef !== undefined) doc.customsImportRef = edit.customsImportRef.trim();
  if (edit.paymentMode !== undefined) doc.paymentMode = edit.paymentMode;
  // Notes added when the document was prepared (not found by validation) stay until it is prepared again.
  const before = parsed.success ? validateDocument(documentSchema.parse(row.payload)) : [];
  const key = (i: Issue) => `${i.level}|${i.field}|${i.message}`;
  const known = new Set(before.map(key));
  const extras = ((row.issues as Issue[]) ?? []).filter((i) => !known.has(key(i)));
  const all = [...validateDocument(doc), ...extras];
  const status = hasErrors(all) ? "draft" : "ready";
  const [updated] = await db()
    .update(schema.einvoiceDocuments)
    .set({ payload: doc, issues: all, status, totalPayable: (computeTotals(doc).payableSen / 100).toFixed(2), updatedAt: new Date() })
    .where(eq(schema.einvoiceDocuments.id, id))
    .returning();
  await audit({ userId, action: "einvoice.edit", entityType: "einvoice_document", entityId: id, summary: `Edited draft ${row.codeNumber}`, before: { lines: (row.payload as EinvoiceDocument).lines?.length }, after: edit });
  return updated;
}

/** Deletes a draft that is no longer wanted. Documents MyInvois has seen are never deleted. */
export async function discardDraft(userId: string, id: string) {
  const [row] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)).limit(1);
  if (!row) throw new EinvoiceError("e-Invoice not found");
  if (!["draft", "ready"].includes(row.status) || row.submittedDocument) throw new EinvoiceError("Only a draft that was never submitted can be discarded");
  await db().delete(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id));
  await audit({ userId, action: "einvoice.discard", entityType: "einvoice_document", entityId: id, summary: `Discarded draft ${row.codeNumber}` });
}

/** Rebuilds a document from its source records. */
export async function prepareAgain(userId: string, id: string) {
  const [row] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)).limit(1);
  if (!row) throw new EinvoiceError("e-Invoice not found");
  const src = row.sourceId ?? "";
  const ym = () => src.split("-").map(Number) as [number, number];
  switch (row.sourceType) {
    case "month":
      return prepareConsolidatedInvoice(userId, ...ym());
    case "refund_month":
      return prepareConsolidatedRefundNote(userId, ...ym());
    case "order":
      return prepareOrderInvoice(userId, src);
    case "refund":
      return prepareRefundNote(userId, src, row.documentType === "credit_note" ? "credit_note" : "refund_note");
    case "supplier_invoice":
      return prepareSelfBilledInvoice(userId, src);
    case "supplier_credit_note":
      return prepareSelfBilledCreditNote(userId, src);
  }
}

/** The UBL JSON a submission would send now, for checking before submission. Not stored. */
export function previewUbl(e: NonNullable<Awaited<ReturnType<typeof getEinvoice>>>) {
  if (!e.doc) throw new EinvoiceError("This document was prepared in the earlier format. Prepare it again.");
  return serialiseUbl(toUbl(e.doc, issueStamp(new Date())));
}

/** The buyer's TIN and e-Invoice details. The details are encrypted; the audit trail records only that they changed. */
export async function saveCustomerEinvoiceDetails(userId: string, customerId: string, taxId: string, profile: EinvoiceProfile) {
  const [c] = await db().select({ id: schema.customers.id, taxId: schema.customers.taxId }).from(schema.customers).where(eq(schema.customers.id, customerId)).limit(1);
  if (!c) throw new EinvoiceError("Customer not found");
  await db()
    .update(schema.customers)
    .set({ taxId: taxId || null, einvoiceProfile: sealProfile(profile) })
    .where(eq(schema.customers.id, customerId));
  await audit({ userId, action: "customer.einvoice_details", entityType: "customer", entityId: customerId, summary: `e-Invoice details saved${c.taxId !== (taxId || null) ? " (TIN changed)" : ""}`, before: { taxId: c.taxId }, after: { taxId: taxId || null, details: "[encrypted]" } });
}

export async function customerEinvoiceDetails(customerId: string) {
  const [c] = await db().select({ taxId: schema.customers.taxId, einvoiceProfile: schema.customers.einvoiceProfile }).from(schema.customers).where(eq(schema.customers.id, customerId)).limit(1);
  if (!c) return null;
  return { taxId: c.taxId ?? "", profile: openProfile(c.einvoiceProfile) };
}

/** The order's own e-Invoice and its refund notes, or the month's consolidated e-Invoice that covers it. */
export async function einvoicesForOrder(orderId: string, processedAt: Date) {
  const own = await db()
    .select({ id: schema.einvoiceDocuments.id, codeNumber: schema.einvoiceDocuments.codeNumber, status: schema.einvoiceDocuments.status, kind: schema.einvoiceDocuments.documentType })
    .from(schema.einvoiceDocuments)
    .where(sql`(${schema.einvoiceDocuments.sourceType} = 'order' AND ${schema.einvoiceDocuments.sourceId} = ${orderId})
      OR (${schema.einvoiceDocuments.sourceType} = 'refund' AND ${schema.einvoiceDocuments.sourceId} IN (SELECT id::text FROM order_refunds WHERE order_id = ${orderId}))`)
    .orderBy(asc(schema.einvoiceDocuments.createdAt));
  if (own.some((d) => d.kind === "invoice")) return { individual: own, consolidated: null };
  const [cons] = await db()
    .select({ id: schema.einvoiceDocuments.id, codeNumber: schema.einvoiceDocuments.codeNumber, status: schema.einvoiceDocuments.status })
    .from(schema.einvoiceDocuments)
    .where(and(eq(schema.einvoiceDocuments.sourceType, "month"), eq(schema.einvoiceDocuments.documentType, "invoice"), eq(schema.einvoiceDocuments.sourceId, localDate(processedAt).slice(0, 7))))
    .limit(1);
  return { individual: own, consolidated: cons ?? null };
}

/* ───────────────────────── Queries ───────────────────────── */

export type EinvoiceListFilter = { status?: string; kind?: string; limit?: number };

export async function listEinvoiceDocuments(filter: EinvoiceListFilter = {}) {
  const where = [];
  if (filter.status) where.push(eq(schema.einvoiceDocuments.status, filter.status as Saved["status"]));
  if (filter.kind) where.push(eq(schema.einvoiceDocuments.documentType, filter.kind as Saved["documentType"]));
  const rows = await db()
    .select()
    .from(schema.einvoiceDocuments)
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(schema.einvoiceDocuments.updatedAt))
    .limit(filter.limit ?? 200);
  return rows.map((r) => {
    const parsed = documentSchema.safeParse(r.payload);
    const issues = (r.issues as Issue[]) ?? [];
    return {
      id: r.id,
      kind: r.documentType as EinvoiceKind,
      isConsolidated: r.isConsolidated,
      sourceType: r.sourceType,
      sourceId: r.sourceId,
      codeNumber: r.codeNumber,
      status: r.status,
      environment: r.environment,
      currency: r.currency,
      totalPayable: r.totalPayable,
      buyer: parsed.success ? parsed.data.buyer.name : null,
      supplier: parsed.success ? parsed.data.supplier.name : null,
      lines: parsed.success ? parsed.data.lines.length : 0,
      errors: issues.filter((i) => i.level === "error").length,
      warnings: issues.filter((i) => i.level === "warning").length,
      externalUuid: r.externalUuid,
      updatedAt: r.updatedAt,
      periodStart: r.periodStart,
    };
  });
}

export async function einvoiceCounts() {
  const rows = (await db().execute(sql`SELECT status, environment, COUNT(*)::int AS n FROM einvoice_documents GROUP BY status, environment`)).rows as { status: string; environment: string | null; n: number }[];
  return rows;
}

export async function getEinvoice(id: string) {
  const [row] = await db().select().from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, id)).limit(1);
  if (!row) return null;
  const parsed = documentSchema.safeParse(row.payload);
  const attempts = await db().select().from(schema.einvoiceAttempts).where(eq(schema.einvoiceAttempts.documentId, id)).orderBy(desc(schema.einvoiceAttempts.createdAt));
  const notes = await db()
    .select({ id: schema.einvoiceDocuments.id, codeNumber: schema.einvoiceDocuments.codeNumber, kind: schema.einvoiceDocuments.documentType, status: schema.einvoiceDocuments.status })
    .from(schema.einvoiceDocuments)
    .where(eq(schema.einvoiceDocuments.originalDocumentId, id));
  const [original] = row.originalDocumentId
    ? await db().select({ id: schema.einvoiceDocuments.id, codeNumber: schema.einvoiceDocuments.codeNumber, status: schema.einvoiceDocuments.status }).from(schema.einvoiceDocuments).where(eq(schema.einvoiceDocuments.id, row.originalDocumentId)).limit(1)
    : [];
  return {
    row,
    doc: parsed.success ? parsed.data : null,
    totals: parsed.success ? computeTotals(parsed.data) : null,
    issues: (row.issues as Issue[]) ?? [],
    attempts,
    notes,
    original: original ?? null,
    kindLabel: KIND_LABELS[row.documentType as EinvoiceKind],
    selfBilled: isSelfBilled(row.documentType as EinvoiceKind),
    isNote: isNote(row.documentType as EinvoiceKind),
    originalKind: originalKindFor(row.documentType as EinvoiceKind),
  };
}

/** What still needs an e-Invoice: ended months without a consolidated document, refunds and self-billing. */
export async function einvoiceWorklist() {
  const today = localDate();
  const months = (
    await db().execute(sql`
      SELECT to_char(o.processed_at AT TIME ZONE ${BUSINESS_TZ}, 'YYYY-MM') AS ym, COUNT(*)::int AS orders
      FROM orders o
      WHERE NOT o.is_excluded
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = 'order' AND d.source_id = o.id::text AND d.document_type = 'invoice')
      GROUP BY 1 ORDER BY 1 DESC LIMIT 24
    `)
  ).rows as { ym: string; orders: number }[];
  const refundMonths = (
    await db().execute(sql`
      SELECT to_char(r.refunded_at AT TIME ZONE ${BUSINESS_TZ}, 'YYYY-MM') AS ym, COUNT(*)::int AS refunds
      FROM order_refunds r JOIN orders o ON o.id = r.order_id
      WHERE NOT o.is_excluded AND (r.returns_amount + r.shipping_refunded + r.tax_refunded) > 0
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = 'order' AND d.source_id = o.id::text AND d.document_type = 'invoice')
      GROUP BY 1 ORDER BY 1 DESC LIMIT 24
    `)
  ).rows as { ym: string; refunds: number }[];
  const docs = await db()
    .select({ sourceType: schema.einvoiceDocuments.sourceType, sourceId: schema.einvoiceDocuments.sourceId, status: schema.einvoiceDocuments.status, id: schema.einvoiceDocuments.id, codeNumber: schema.einvoiceDocuments.codeNumber })
    .from(schema.einvoiceDocuments)
    .where(inArray(schema.einvoiceDocuments.sourceType, ["month", "refund_month"]));
  const doc = (type: string, ym: string) => docs.find((d) => d.sourceType === type && d.sourceId === ym) ?? null;
  const ended = (ym: string) => `${ym}-01` <= today && monthBounds(Number(ym.slice(0, 4)), Number(ym.slice(5, 7))).end < today;
  const refundsIndividual = (
    await db().execute(sql`
      SELECT r.id, r.refunded_at, o.order_number, (r.returns_amount + r.shipping_refunded + r.tax_refunded) AS amount
      FROM order_refunds r JOIN orders o ON o.id = r.order_id
      JOIN einvoice_documents d ON d.source_type = 'order' AND d.source_id = o.id::text AND d.document_type = 'invoice'
      WHERE (r.returns_amount + r.shipping_refunded + r.tax_refunded) > 0
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents n WHERE n.source_type = 'refund' AND n.source_id = r.id::text)
      ORDER BY r.refunded_at DESC LIMIT 50
    `)
  ).rows as { id: string; refunded_at: string; order_number: string; amount: string }[];
  const selfBilled = (
    await db().execute(sql`
      SELECT i.id, i.internal_no, i.supplier_invoice_no, i.invoice_date, i.currency, i.total, s.name AS supplier
      FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id
      WHERE s.self_billed_classification IS NOT NULL AND i.status NOT IN ('draft', 'void')
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = 'supplier_invoice' AND d.source_id = i.id::text)
      ORDER BY i.invoice_date DESC LIMIT 50
    `)
  ).rows as { id: string; internal_no: string; supplier_invoice_no: string; invoice_date: string; currency: string; total: string; supplier: string }[];
  const selfBilledCredits = (
    await db().execute(sql`
      SELECT c.id, c.credit_no, c.supplier_credit_note_no, c.credit_date, c.currency, c.total, s.name AS supplier
      FROM supplier_credit_notes c JOIN suppliers s ON s.id = c.supplier_id
      WHERE s.self_billed_classification IS NOT NULL AND c.status NOT IN ('draft', 'void')
        AND NOT EXISTS (SELECT 1 FROM einvoice_documents d WHERE d.source_type = 'supplier_credit_note' AND d.source_id = c.id::text)
      ORDER BY c.credit_date DESC LIMIT 50
    `)
  ).rows as { id: string; credit_no: string; supplier_credit_note_no: string; credit_date: string; currency: string; total: string; supplier: string }[];
  return {
    months: months.map((m) => ({ ...m, ended: ended(m.ym), document: doc("month", m.ym) })),
    refundMonths: refundMonths.map((m) => ({ ...m, ended: ended(m.ym), document: doc("refund_month", m.ym) })),
    refundsIndividual,
    selfBilled,
    selfBilledCredits,
  };
}
