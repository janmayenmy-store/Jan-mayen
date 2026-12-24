/**
 * Accounts payable ageing and the purchase report.
 *
 * Ageing (as at a date) lists open items: each supplier invoice posted on or before the date, less what was paid
 * or credited against it on or before the date, aged by days past its due date. Payments not allocated to an
 * invoice and credit notes not applied are shown as unapplied credits. A document voided after the date still
 * counts at the date.
 *
 * The total is agreed to the 2000 Accounts Payable control account at the date, supplier by supplier. A
 * difference comes from postings that are not open items, chiefly exchange revaluation of foreign-currency
 * invoices and journals naming the supplier; it is shown, never adjusted away.
 *
 * The purchase report covers a period: supplier invoices (by invoice date) and credit notes (by credit date) by
 * supplier, and goods received (by received date) by product, at landed cost in ringgit.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { daysBetween, formatDate, formatPeriod, type Period } from "@/lib/dates";
import type { ReportDoc } from "@/lib/export";

export const AGEING_BUCKETS = ["current", "d1_30", "d31_60", "d61_90", "d90"] as const;
export type AgeingBucket = (typeof AGEING_BUCKETS)[number];
export const AGEING_LABELS: Record<AgeingBucket, string> = { current: "Not yet due", d1_30: "1–30 days", d31_60: "31–60 days", d61_90: "61–90 days", d90: "Over 90 days" };

const bucketOf = (daysOverdue: number): AgeingBucket => (daysOverdue <= 0 ? "current" : daysOverdue <= 30 ? "d1_30" : daysOverdue <= 60 ? "d31_60" : daysOverdue <= 90 ? "d61_90" : "d90");
const r2 = (n: number) => Math.round(n * 100) / 100;

export type OpenItem = {
  kind: "invoice" | "payment" | "credit_note";
  id: string;
  supplierId: string;
  supplier: string;
  ref: string;
  supplierRef: string | null;
  date: string;
  dueDate: string | null;
  daysOverdue: number | null;
  bucket: AgeingBucket | "unapplied";
  amount: number; // MYR outstanding; negative for unapplied credits
};

/** Date of the journal entry that reversed a document (its void), if any. */
const voidedOn = (sourceType: string, idCol: ReturnType<typeof sql>) =>
  sql`(SELECT MIN(je.entry_date) FROM journal_entries je WHERE je.source_type = ${sourceType} AND je.source_id = ${idCol}::text AND je.reversal_of_id IS NOT NULL)`;
const postedOn = (sourceType: string, idCol: ReturnType<typeof sql>) =>
  sql`(SELECT MIN(je.entry_date) FROM journal_entries je WHERE je.source_type = ${sourceType} AND je.source_id = ${idCol}::text AND je.reversal_of_id IS NULL)`;

export async function payablesAgeing(asOf: string) {
  const [invoices, payments, credits, ledger] = await Promise.all([
    db().execute(sql`
      WITH inv AS (
        SELECT i.id, i.internal_no, i.supplier_invoice_no, i.supplier_id, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date,
               to_char(i.due_date, 'YYYY-MM-DD') AS due_date, i.total_myr, i.withheld_myr,
               ${postedOn("supplier_invoice", sql`i.id`)} AS posted_on, ${voidedOn("supplier_invoice", sql`i.id`)} AS voided_on
        FROM supplier_invoices i WHERE i.status <> 'draft'
      ),
      paid AS (
        SELECT a.supplier_invoice_id AS id, SUM(a.amount_myr + a.fx_difference_myr) AS amt
        FROM supplier_payment_allocations a JOIN supplier_payments p ON p.id = a.payment_id
        WHERE p.payment_date <= ${asOf} AND (p.status = 'posted' OR ${voidedOn("supplier_payment", sql`p.id`)} > ${asOf})
        GROUP BY a.supplier_invoice_id
      ),
      credited AS (
        SELECT ca.supplier_invoice_id AS id, SUM(ca.amount_myr) AS amt
        FROM supplier_credit_applications ca JOIN supplier_credit_notes cn ON cn.id = ca.credit_note_id
        WHERE ca.supplier_invoice_id IS NOT NULL AND ca.applied_date <= ${asOf} AND (cn.status <> 'void' OR ${voidedOn("supplier_credit_note", sql`cn.id`)} > ${asOf})
        GROUP BY ca.supplier_invoice_id
      )
      SELECT inv.*, s.name AS supplier, inv.total_myr - inv.withheld_myr - COALESCE(paid.amt, 0) - COALESCE(credited.amt, 0) AS outstanding
      FROM inv JOIN suppliers s ON s.id = inv.supplier_id
      LEFT JOIN paid ON paid.id = inv.id LEFT JOIN credited ON credited.id = inv.id
      WHERE inv.posted_on <= ${asOf} AND (inv.voided_on IS NULL OR inv.voided_on > ${asOf})
        AND ABS(inv.total_myr - inv.withheld_myr - COALESCE(paid.amt, 0) - COALESCE(credited.amt, 0)) >= 0.005
      ORDER BY s.name, inv.due_date, inv.internal_no`),
    db().execute(sql`
      SELECT p.id, p.payment_no, p.supplier_id, s.name AS supplier, to_char(p.payment_date, 'YYYY-MM-DD') AS d, p.reference,
             p.amount_myr - COALESCE((SELECT SUM(a.amount_myr) FROM supplier_payment_allocations a WHERE a.payment_id = p.id), 0) AS unallocated
      FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.payment_date <= ${asOf} AND (p.status = 'posted' OR ${voidedOn("supplier_payment", sql`p.id`)} > ${asOf})
        AND p.amount_myr - COALESCE((SELECT SUM(a.amount_myr) FROM supplier_payment_allocations a WHERE a.payment_id = p.id), 0) >= 0.005
      ORDER BY s.name, p.payment_date`),
    db().execute(sql`
      SELECT cn.id, cn.credit_no, cn.supplier_credit_note_no, cn.supplier_id, s.name AS supplier, to_char(cn.credit_date, 'YYYY-MM-DD') AS d,
             cn.total_myr - COALESCE((SELECT SUM(ca.amount_myr) FROM supplier_credit_applications ca WHERE ca.credit_note_id = cn.id AND ca.applied_date <= ${asOf}), 0) AS unapplied
      FROM supplier_credit_notes cn JOIN suppliers s ON s.id = cn.supplier_id
      WHERE cn.status <> 'draft' AND ${postedOn("supplier_credit_note", sql`cn.id`)} <= ${asOf}
        AND (cn.status <> 'void' OR ${voidedOn("supplier_credit_note", sql`cn.id`)} > ${asOf})
        AND cn.total_myr - COALESCE((SELECT SUM(ca.amount_myr) FROM supplier_credit_applications ca WHERE ca.credit_note_id = cn.id AND ca.applied_date <= ${asOf}), 0) >= 0.005
      ORDER BY s.name, cn.credit_date`),
    db().execute(sql`
      SELECT jl.supplier_id, s.name AS supplier, SUM(jl.credit - jl.debit) AS balance
      FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
      LEFT JOIN suppliers s ON s.id = jl.supplier_id
      WHERE a.code = ${ACC.payable} AND je.status = 'posted' AND je.entry_date <= ${asOf}
      GROUP BY jl.supplier_id, s.name`),
  ]);

  const items: OpenItem[] = [
    ...(invoices.rows as Record<string, string>[]).map((x) => {
      const overdue = daysBetween(x.due_date, asOf);
      return {
        kind: "invoice" as const,
        id: x.id,
        supplierId: x.supplier_id,
        supplier: x.supplier,
        ref: x.internal_no,
        supplierRef: x.supplier_invoice_no,
        date: x.invoice_date,
        dueDate: x.due_date,
        daysOverdue: overdue,
        bucket: bucketOf(overdue),
        amount: r2(Number(x.outstanding)),
      };
    }),
    ...(payments.rows as Record<string, string>[]).map((x) => ({
      kind: "payment" as const,
      id: x.id,
      supplierId: x.supplier_id,
      supplier: x.supplier,
      ref: x.payment_no,
      supplierRef: x.reference ?? null,
      date: x.d,
      dueDate: null,
      daysOverdue: null,
      bucket: "unapplied" as const,
      amount: -r2(Number(x.unallocated)),
    })),
    ...(credits.rows as Record<string, string>[]).map((x) => ({
      kind: "credit_note" as const,
      id: x.id,
      supplierId: x.supplier_id,
      supplier: x.supplier,
      ref: x.credit_no,
      supplierRef: x.supplier_credit_note_no,
      date: x.d,
      dueDate: null,
      daysOverdue: null,
      bucket: "unapplied" as const,
      amount: -r2(Number(x.unapplied)),
    })),
  ];

  type Row = { supplierId: string | null; supplier: string; buckets: Record<AgeingBucket | "unapplied", number>; total: number; ledger: number; difference: number };
  const zero = () => ({ current: 0, d1_30: 0, d31_60: 0, d61_90: 0, d90: 0, unapplied: 0 });
  const bySupplier = new Map<string, Row>();
  const key = (id: string | null) => id ?? "none";
  for (const it of items) {
    const row = bySupplier.get(key(it.supplierId)) ?? { supplierId: it.supplierId, supplier: it.supplier, buckets: zero(), total: 0, ledger: 0, difference: 0 };
    row.buckets[it.bucket] = r2(row.buckets[it.bucket] + it.amount);
    row.total = r2(row.total + it.amount);
    bySupplier.set(key(it.supplierId), row);
  }
  for (const l of ledger.rows as { supplier_id: string | null; supplier: string | null; balance: string }[]) {
    const bal = r2(Number(l.balance));
    if (!bal) continue;
    const row = bySupplier.get(key(l.supplier_id)) ?? { supplierId: l.supplier_id, supplier: l.supplier ?? "No supplier named", buckets: zero(), total: 0, ledger: 0, difference: 0 };
    row.ledger = bal;
    bySupplier.set(key(l.supplier_id), row);
  }
  const suppliers = [...bySupplier.values()].map((r) => ({ ...r, difference: r2(r.total - r.ledger) })).sort((a, b) => a.supplier.localeCompare(b.supplier));
  const totals = { buckets: zero(), total: 0, ledger: 0, difference: 0 };
  for (const s of suppliers) {
    for (const b of [...AGEING_BUCKETS, "unapplied"] as const) totals.buckets[b] = r2(totals.buckets[b] + s.buckets[b]);
    totals.total = r2(totals.total + s.total);
    totals.ledger = r2(totals.ledger + s.ledger);
  }
  totals.difference = r2(totals.total - totals.ledger);
  return { asOf, items, suppliers, totals };
}

export type PayablesAgeing = Awaited<ReturnType<typeof payablesAgeing>>;

const KIND_LABEL = { invoice: "Invoice", payment: "Unallocated payment", credit_note: "Unapplied credit note" } as const;

export async function payablesAgeingDoc(asOf: string): Promise<ReportDoc> {
  const a = await payablesAgeing(asOf);
  const bucketCols = AGEING_BUCKETS.map((b) => ({ key: b, label: AGEING_LABELS[b], format: "money" as const }));
  const notes = [
    "Open items from the ERP's supplier documents, aged by days past the due date at the report date.",
    `The total is agreed to the ${ACC.payable} Accounts Payable control account; a difference comes from postings that are not open items, such as exchange revaluation or journals naming the supplier.`,
  ];
  if (a.totals.difference) notes.push(`Open items differ from the control account by RM ${a.totals.difference.toFixed(2)} in total; see the Difference column.`);
  return {
    title: "Accounts payable ageing",
    meta: [{ label: "As at", value: formatDate(asOf) }],
    kpis: [
      { label: "Open items", value: a.totals.total, format: "money" },
      { label: `Ledger ${ACC.payable}`, value: a.totals.ledger, format: "money" },
      { label: "Overdue", value: r2(a.totals.buckets.d1_30 + a.totals.buckets.d31_60 + a.totals.buckets.d61_90 + a.totals.buckets.d90), format: "money" },
    ],
    sheets: [
      {
        name: "By supplier",
        columns: [
          { key: "supplier", label: "Supplier", width: 30 },
          ...bucketCols,
          { key: "unapplied", label: "Unapplied credits", format: "money" },
          { key: "total", label: "Total", format: "money" },
          { key: "ledger", label: `Ledger ${ACC.payable}`, format: "money" },
          { key: "difference", label: "Difference", format: "money" },
        ],
        rows: [
          ...a.suppliers.map((s) => ({ supplier: s.supplier, ...s.buckets, total: s.total, ledger: s.ledger, difference: s.difference })),
          { supplier: "Total", kind: "total", ...a.totals.buckets, total: a.totals.total, ledger: a.totals.ledger, difference: a.totals.difference },
        ],
      },
      {
        name: "Open items",
        columns: [
          { key: "supplier", label: "Supplier", width: 26 },
          { key: "kind", label: "Document", width: 20 },
          { key: "ref", label: "Number", width: 16 },
          { key: "supplierRef", label: "Supplier's ref.", width: 18 },
          { key: "date", label: "Date", format: "date" },
          { key: "dueDate", label: "Due", format: "date" },
          { key: "daysOverdue", label: "Days overdue", format: "integer" },
          { key: "amount", label: "Outstanding", format: "money" },
        ],
        rows: a.items.map((i) => ({ supplier: i.supplier, kind: KIND_LABEL[i.kind], ref: i.ref, supplierRef: i.supplierRef ?? "", date: i.date, dueDate: i.dueDate, daysOverdue: i.daysOverdue !== null && i.daysOverdue > 0 ? i.daysOverdue : null, amount: i.amount })),
        pdfRows: 500,
      },
    ],
    notes,
  };
}

/* ───────────────────────────── Purchase report ───────────────────────────── */

export async function purchaseReport(p: Period) {
  const [bySupplier, invoices, byProduct] = await Promise.all([
    db().execute(sql`
      WITH inv AS (
        SELECT i.supplier_id, COUNT(*)::int AS n, SUM(i.subtotal * i.exchange_rate) AS subtotal, SUM(i.tax_amount * i.exchange_rate) AS tax, SUM(i.total_myr) AS total
        FROM supplier_invoices i WHERE i.status IN ('posted', 'partially_paid', 'paid') AND i.invoice_date BETWEEN ${p.start} AND ${p.end}
        GROUP BY i.supplier_id
      ),
      cn AS (
        SELECT c.supplier_id, COUNT(*)::int AS n, SUM(c.total_myr) AS total
        FROM supplier_credit_notes c WHERE c.status IN ('posted', 'partially_applied', 'applied') AND c.credit_date BETWEEN ${p.start} AND ${p.end}
        GROUP BY c.supplier_id
      )
      SELECT s.id, s.name, COALESCE(inv.n, 0) AS invoices, COALESCE(inv.subtotal, 0) AS subtotal, COALESCE(inv.tax, 0) AS tax, COALESCE(inv.total, 0) AS total,
             COALESCE(cn.n, 0) AS credit_notes, COALESCE(cn.total, 0) AS credits
      FROM suppliers s LEFT JOIN inv ON inv.supplier_id = s.id LEFT JOIN cn ON cn.supplier_id = s.id
      WHERE inv.supplier_id IS NOT NULL OR cn.supplier_id IS NOT NULL
      ORDER BY COALESCE(inv.total, 0) DESC, s.name`),
    db().execute(sql`
      SELECT i.id, i.internal_no, i.supplier_invoice_no, s.name AS supplier, to_char(i.invoice_date, 'YYYY-MM-DD') AS invoice_date, i.currency, i.total,
             i.exchange_rate, i.subtotal * i.exchange_rate AS subtotal_myr, i.tax_amount * i.exchange_rate AS tax_myr, i.total_myr, i.status, po.po_no, g.grn_no
      FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN purchase_orders po ON po.id = i.purchase_order_id LEFT JOIN goods_receipts g ON g.id = i.goods_receipt_id
      WHERE i.status IN ('posted', 'partially_paid', 'paid') AND i.invoice_date BETWEEN ${p.start} AND ${p.end}
      ORDER BY i.invoice_date, i.internal_no`),
    db().execute(sql`
      SELECT p.title AS product, v.color, v.size, v.sku, SUM(l.quantity)::int AS units,
             SUM(l.quantity * (l.unit_cost_myr + l.landed_cost_per_unit)) AS value, COUNT(DISTINCT g.id)::int AS receipts
      FROM goods_receipt_lines l JOIN goods_receipts g ON g.id = l.goods_receipt_id
      JOIN variants v ON v.id = l.variant_id JOIN products p ON p.id = v.product_id
      WHERE g.status = 'posted' AND g.received_date BETWEEN ${p.start} AND ${p.end}
      GROUP BY p.title, v.color, v.size, v.sku
      ORDER BY SUM(l.quantity * (l.unit_cost_myr + l.landed_cost_per_unit)) DESC, p.title`),
  ]);
  const n = (v: unknown) => r2(Number(v ?? 0));
  const suppliers = (bySupplier.rows as Record<string, unknown>[]).map((x) => ({
    supplierId: String(x.id),
    supplier: String(x.name),
    invoices: Number(x.invoices),
    subtotal: n(x.subtotal),
    tax: n(x.tax),
    total: n(x.total),
    creditNotes: Number(x.credit_notes),
    credits: n(x.credits),
    net: r2(n(x.total) - n(x.credits)),
  }));
  const products = (byProduct.rows as Record<string, unknown>[]).map((x) => ({
    product: String(x.product),
    color: (x.color as string | null) ?? null,
    size: (x.size as string | null) ?? null,
    sku: (x.sku as string | null) ?? null,
    units: Number(x.units),
    value: n(x.value),
    receipts: Number(x.receipts),
  }));
  const sum = <T,>(xs: T[], f: (x: T) => number) => r2(xs.reduce((t, x) => t + f(x), 0));
  return {
    period: p,
    suppliers,
    invoices: (invoices.rows as Record<string, unknown>[]).map((x) => ({
      id: String(x.id),
      internalNo: String(x.internal_no),
      supplierInvoiceNo: String(x.supplier_invoice_no),
      supplier: String(x.supplier),
      date: String(x.invoice_date),
      currency: String(x.currency),
      total: n(x.total),
      exchangeRate: Number(x.exchange_rate),
      subtotalMyr: n(x.subtotal_myr),
      taxMyr: n(x.tax_myr),
      totalMyr: n(x.total_myr),
      status: String(x.status),
      poNo: (x.po_no as string | null) ?? null,
      grnNo: (x.grn_no as string | null) ?? null,
    })),
    products,
    totals: {
      invoices: suppliers.reduce((t, s) => t + s.invoices, 0),
      subtotal: sum(suppliers, (s) => s.subtotal),
      tax: sum(suppliers, (s) => s.tax),
      total: sum(suppliers, (s) => s.total),
      credits: sum(suppliers, (s) => s.credits),
      net: sum(suppliers, (s) => s.net),
      unitsReceived: products.reduce((t, x) => t + x.units, 0),
      receivedValue: sum(products, (x) => x.value),
    },
  };
}

export type PurchaseReport = Awaited<ReturnType<typeof purchaseReport>>;

export async function purchaseReportDoc(p: Period): Promise<ReportDoc> {
  const r = await purchaseReport(p);
  return {
    title: "Purchase report",
    meta: [{ label: "Period", value: formatPeriod(p) }],
    kpis: [
      { label: "Invoiced (incl. tax)", value: r.totals.total, format: "money" },
      { label: "Credit notes", value: r.totals.credits, format: "money" },
      { label: "Net purchases", value: r.totals.net, format: "money" },
      { label: "Units received", value: r.totals.unitsReceived, format: "integer" },
    ],
    sheets: [
      {
        name: "By supplier",
        columns: [
          { key: "supplier", label: "Supplier", width: 30 },
          { key: "invoices", label: "Invoices", format: "integer" },
          { key: "subtotal", label: "Before tax", format: "money" },
          { key: "tax", label: "Tax", format: "money" },
          { key: "total", label: "Invoiced", format: "money" },
          { key: "credits", label: "Credit notes", format: "money" },
          { key: "net", label: "Net", format: "money" },
        ],
        rows: [...r.suppliers, { supplier: "Total", kind: "total", invoices: r.totals.invoices, subtotal: r.totals.subtotal, tax: r.totals.tax, total: r.totals.total, credits: r.totals.credits, net: r.totals.net }],
      },
      {
        name: "Invoices",
        columns: [
          { key: "date", label: "Date", format: "date" },
          { key: "internalNo", label: "Number", width: 14 },
          { key: "supplierInvoiceNo", label: "Supplier's no.", width: 18 },
          { key: "supplier", label: "Supplier", width: 26 },
          { key: "currency", label: "Currency", width: 9 },
          { key: "total", label: "Total (currency)", format: "money" },
          { key: "exchangeRate", label: "Rate", format: "number" },
          { key: "subtotalMyr", label: "Before tax (RM)", format: "money" },
          { key: "taxMyr", label: "Tax (RM)", format: "money" },
          { key: "totalMyr", label: "Total (RM)", format: "money" },
          { key: "poNo", label: "PO", width: 12 },
          { key: "grnNo", label: "GRN", width: 12 },
        ],
        rows: r.invoices,
        pdfRows: 500,
      },
      {
        name: "Received by product",
        columns: [
          { key: "product", label: "Product", width: 32 },
          { key: "color", label: "Colour", width: 14 },
          { key: "size", label: "Size", width: 10 },
          { key: "sku", label: "SKU", width: 16 },
          { key: "units", label: "Units", format: "integer" },
          { key: "value", label: "Landed cost (RM)", format: "money" },
          { key: "receipts", label: "Receipts", format: "integer" },
        ],
        rows: r.products,
        pdfRows: 500,
      },
    ],
    notes: [
      "Supplier invoices by invoice date and credit notes by credit date, posted ones only, in ringgit at each document's rate. Tax is as shown on the supplier's invoice.",
      "Goods received by received date, at unit cost plus landed cost per unit in ringgit, posted receipts only. Receipts and invoices for the same goods can fall in different periods.",
    ],
  };
}
