import { sql, type SQL } from "drizzle-orm";
import { db } from "@/lib/db";

/** Read models for purchase returns and supplier credit notes. */

const rows = async <T>(q: SQL) => (await db().execute(q)).rows as T[];

/** Journal entries a document posted (main, reversals, refunds), with the debit total of each. */
async function entriesFor(sourceType: string, id: string) {
  return rows<{ id: string; entry_no: string; entry_date: string; description: string; source_event: string; amount: string }>(sql`
    SELECT e.id, e.entry_no, e.entry_date::text, e.description, e.source_event, SUM(l.debit)::text AS amount
    FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id = e.id
    WHERE e.source_type = ${sourceType} AND e.source_id = ${id}
    GROUP BY e.id ORDER BY e.entry_date, e.entry_no`);
}

/* ───────────── Purchase returns ───────────── */

export async function listPurchaseReturns(f: { status?: string } = {}) {
  return rows<{
    id: string;
    return_no: string;
    status: string;
    return_date: string;
    reason: string;
    cost_only: boolean;
    supplier: string;
    supplier_id: string;
    grn_id: string;
    grn_no: string;
    warehouse: string;
    units: number;
    value: string;
    credit_id: string | null;
    credit_no: string | null;
  }>(sql`
    SELECT r.id, r.return_no, r.status, r.return_date::text, r.reason, r.cost_only, s.name AS supplier, s.id AS supplier_id, g.id AS grn_id, g.grn_no, w.name AS warehouse,
           COALESCE((SELECT SUM(l.quantity) FROM purchase_return_lines l WHERE l.purchase_return_id = r.id), 0)::int AS units,
           COALESCE((SELECT SUM(l.quantity * l.unit_cost_myr) FROM purchase_return_lines l WHERE l.purchase_return_id = r.id), 0)::text AS value,
           c.id AS credit_id, c.credit_no
    FROM purchase_returns r JOIN suppliers s ON s.id = r.supplier_id JOIN goods_receipts g ON g.id = r.goods_receipt_id JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN LATERAL (SELECT id, credit_no FROM supplier_credit_notes WHERE purchase_return_id = r.id AND status <> 'void' ORDER BY created_at LIMIT 1) c ON true
    WHERE ${f.status ? sql`r.status = ${f.status}` : sql`true`}
    ORDER BY r.return_date DESC, r.return_no DESC LIMIT 300`);
}

export async function purchaseReturnDetail(id: string) {
  const [ret] = await rows<{
    id: string;
    return_no: string;
    status: "draft" | "posted" | "cancelled";
    return_date: string;
    reason: string;
    note: string | null;
    cost_only: boolean;
    posted_at: string | null;
    supplier_id: string;
    supplier: string;
    grn_id: string;
    grn_no: string;
    po_id: string;
    po_no: string;
    currency: string;
    warehouse_id: string;
    warehouse: string;
    warehouse_type: string;
    created_by: string | null;
    posted_by: string | null;
  }>(sql`
    SELECT r.id, r.return_no, r.status, r.return_date::text, r.reason, r.note, r.cost_only, r.posted_at::text, s.id AS supplier_id, s.name AS supplier,
           g.id AS grn_id, g.grn_no, p.id AS po_id, p.po_no, p.currency, w.id AS warehouse_id, w.name AS warehouse, w.type AS warehouse_type,
           cu.name AS created_by, pu.name AS posted_by
    FROM purchase_returns r JOIN suppliers s ON s.id = r.supplier_id JOIN goods_receipts g ON g.id = r.goods_receipt_id
    JOIN purchase_orders p ON p.id = g.purchase_order_id JOIN warehouses w ON w.id = r.warehouse_id
    LEFT JOIN users cu ON cu.id = r.created_by LEFT JOIN users pu ON pu.id = r.posted_by
    WHERE r.id = ${id}`);
  if (!ret) return null;
  const [lines, credits, entries, pendingShopify] = await Promise.all([
    rows<{ id: string; label: string; sku: string | null; quantity: number; unit_cost_myr: string; unit_avg_cost: string | null; received: number }>(sql`
      SELECT l.id, CASE WHEN v.title = 'Default Title' THEN pr.title ELSE pr.title || ' — ' || v.title END AS label, v.sku, l.quantity, l.unit_cost_myr::text, l.unit_avg_cost::text, gl.quantity AS received
      FROM purchase_return_lines l JOIN variants v ON v.id = l.variant_id JOIN products pr ON pr.id = v.product_id
      JOIN goods_receipt_lines gl ON gl.id = l.goods_receipt_line_id
      WHERE l.purchase_return_id = ${id} ORDER BY pr.title, v.position`),
    rows<{ id: string; credit_no: string; supplier_credit_note_no: string; status: string; total_myr: string }>(sql`
      SELECT id, credit_no, supplier_credit_note_no, status, total_myr::text FROM supplier_credit_notes WHERE purchase_return_id = ${id} ORDER BY created_at`),
    entriesFor("purchase_return", id),
    rows<{ quantity: number }>(sql`SELECT COALESCE(SUM(-quantity), 0)::int AS quantity FROM shopify_expected_changes WHERE source_type = 'purchase_return' AND source_id = ${id} AND quantity <> 0`),
  ]);
  return { ret, lines, credits, entries, shopifyUnitsPending: Number(pendingShopify[0]?.quantity ?? 0) };
}

/** Posted receipts with units still available to send back (net of posted and draft returns). */
export async function returnableReceipts() {
  return rows<{ id: string; grn_no: string; received_date: string; po_no: string; supplier: string; warehouse: string; units_left: number }>(sql`
    SELECT g.id, g.grn_no, g.received_date::text, p.po_no, s.name AS supplier, w.name AS warehouse,
           (SUM(gl.quantity) - COALESCE((SELECT SUM(l.quantity) FROM purchase_return_lines l JOIN purchase_returns r ON r.id = l.purchase_return_id
                                         WHERE r.goods_receipt_id = g.id AND r.status IN ('draft', 'posted')), 0))::int AS units_left
    FROM goods_receipts g JOIN goods_receipt_lines gl ON gl.goods_receipt_id = g.id JOIN purchase_orders p ON p.id = g.purchase_order_id
    JOIN suppliers s ON s.id = p.supplier_id JOIN warehouses w ON w.id = g.warehouse_id
    WHERE g.status = 'posted'
    GROUP BY g.id, p.po_no, s.name, w.name
    HAVING SUM(gl.quantity) > COALESCE((SELECT SUM(l.quantity) FROM purchase_return_lines l JOIN purchase_returns r ON r.id = l.purchase_return_id
                                        WHERE r.goods_receipt_id = g.id AND r.status IN ('draft', 'posted')), 0)
    ORDER BY g.received_date DESC, g.grn_no DESC LIMIT 100`);
}

/** A receipt's lines with what is left to return, for the new-return form. */
export async function receiptForReturn(grnId: string) {
  const [grn] = await rows<{ id: string; grn_no: string; status: string; received_date: string; po_no: string; supplier: string; warehouse_id: string; warehouse: string; warehouse_type: string }>(sql`
    SELECT g.id, g.grn_no, g.status, g.received_date::text, p.po_no, s.name AS supplier, w.id AS warehouse_id, w.name AS warehouse, w.type AS warehouse_type
    FROM goods_receipts g JOIN purchase_orders p ON p.id = g.purchase_order_id JOIN suppliers s ON s.id = p.supplier_id JOIN warehouses w ON w.id = g.warehouse_id
    WHERE g.id = ${grnId}`);
  if (!grn) return null;
  const lines = await rows<{ id: string; label: string; sku: string | null; received: number; returned: number; unit_cost_myr: string }>(sql`
    SELECT gl.id, CASE WHEN v.title = 'Default Title' THEN pr.title ELSE pr.title || ' — ' || v.title END AS label, v.sku, gl.quantity AS received,
           COALESCE((SELECT SUM(l.quantity) FROM purchase_return_lines l JOIN purchase_returns r ON r.id = l.purchase_return_id
                     WHERE l.goods_receipt_line_id = gl.id AND r.status IN ('draft', 'posted')), 0)::int AS returned,
           gl.unit_cost_myr::text
    FROM goods_receipt_lines gl JOIN variants v ON v.id = gl.variant_id JOIN products pr ON pr.id = v.product_id
    WHERE gl.goods_receipt_id = ${grnId} ORDER BY pr.title, v.position`);
  return { grn, lines };
}

/* ───────────── Supplier credit notes ───────────── */

export async function listSupplierCredits(f: { status?: string; supplierId?: string } = {}) {
  const conds: SQL[] = [];
  if (f.status === "open") conds.push(sql`c.status IN ('posted', 'partially_applied')`);
  else if (f.status) conds.push(sql`c.status = ${f.status}`);
  if (f.supplierId) conds.push(sql`c.supplier_id = ${f.supplierId}`);
  return rows<{
    id: string;
    credit_no: string;
    supplier_credit_note_no: string;
    status: string;
    credit_date: string;
    currency: string;
    total: string;
    total_myr: string;
    amount_applied_myr: string;
    supplier_id: string;
    supplier: string;
    invoice_id: string | null;
    invoice_no: string | null;
    return_id: string | null;
    return_no: string | null;
  }>(sql`
    SELECT c.id, c.credit_no, c.supplier_credit_note_no, c.status, c.credit_date::text, c.currency, c.total::text, c.total_myr::text, c.amount_applied_myr::text,
           s.id AS supplier_id, s.name AS supplier, i.id AS invoice_id, i.supplier_invoice_no AS invoice_no, r.id AS return_id, r.return_no
    FROM supplier_credit_notes c JOIN suppliers s ON s.id = c.supplier_id
    LEFT JOIN supplier_invoices i ON i.id = c.supplier_invoice_id LEFT JOIN purchase_returns r ON r.id = c.purchase_return_id
    WHERE ${conds.length ? sql.join(conds, sql` AND `) : sql`true`}
    ORDER BY c.credit_date DESC, c.credit_no DESC LIMIT 300`);
}

export async function supplierCreditDetail(id: string) {
  const [cn] = await rows<{
    id: string;
    credit_no: string;
    supplier_credit_note_no: string;
    status: "draft" | "posted" | "partially_applied" | "applied" | "void";
    credit_date: string;
    currency: string;
    exchange_rate: string;
    subtotal: string;
    tax_amount: string;
    total: string;
    total_myr: string;
    amount_applied_myr: string;
    note: string | null;
    supplier_id: string;
    supplier: string;
    invoice_id: string | null;
    invoice_no: string | null;
    invoice_internal_no: string | null;
    return_id: string | null;
    return_no: string | null;
    created_by: string | null;
  }>(sql`
    SELECT c.id, c.credit_no, c.supplier_credit_note_no, c.status, c.credit_date::text, c.currency, c.exchange_rate::text, c.subtotal::text, c.tax_amount::text,
           c.total::text, c.total_myr::text, c.amount_applied_myr::text, c.note, s.id AS supplier_id, s.name AS supplier,
           i.id AS invoice_id, i.supplier_invoice_no AS invoice_no, i.internal_no AS invoice_internal_no, r.id AS return_id, r.return_no, u.name AS created_by
    FROM supplier_credit_notes c JOIN suppliers s ON s.id = c.supplier_id
    LEFT JOIN supplier_invoices i ON i.id = c.supplier_invoice_id LEFT JOIN purchase_returns r ON r.id = c.purchase_return_id
    LEFT JOIN users u ON u.id = c.created_by
    WHERE c.id = ${id}`);
  if (!cn) return null;
  const [lines, applications, entries] = await Promise.all([
    rows<{ id: string; description: string; code: string; account: string; quantity: string; unit_price: string; amount: string; tax_code: string | null }>(sql`
      SELECT l.id, l.description, a.code, a.name AS account, l.quantity::text, l.unit_price::text, l.amount::text, l.tax_code
      FROM supplier_credit_note_lines l JOIN accounts a ON a.id = l.account_id WHERE l.credit_note_id = ${id} ORDER BY l.id`),
    rows<{ id: string; kind: "invoice" | "refund"; applied_date: string; amount_myr: string; reference: string | null; invoice_id: string | null; invoice_no: string | null; bank: string | null }>(sql`
      SELECT a.id, a.kind, a.applied_date::text, a.amount_myr::text, a.reference, i.id AS invoice_id, i.supplier_invoice_no AS invoice_no, b.name AS bank
      FROM supplier_credit_applications a LEFT JOIN supplier_invoices i ON i.id = a.supplier_invoice_id LEFT JOIN bank_accounts b ON b.id = a.bank_account_id
      WHERE a.credit_note_id = ${id} ORDER BY a.applied_date, a.created_at`),
    entriesFor("supplier_credit_note", id),
  ]);
  return { cn, lines, applications, entries };
}

/** Credit notes used on a supplier invoice, for the invoice page. */
export async function creditsOnInvoice(invoiceId: string) {
  return rows<{ id: string; credit_note_id: string; credit_no: string; supplier_credit_note_no: string; applied_date: string; amount_myr: string }>(sql`
    SELECT a.id, c.id AS credit_note_id, c.credit_no, c.supplier_credit_note_no, a.applied_date::text, a.amount_myr::text
    FROM supplier_credit_applications a JOIN supplier_credit_notes c ON c.id = a.credit_note_id
    WHERE a.supplier_invoice_id = ${invoiceId} AND a.kind = 'invoice'
    ORDER BY a.applied_date, a.created_at`);
}

/** Unused credit the supplier still owes the business, for the payment and invoice screens. */
export async function unusedSupplierCredit(supplierId: string) {
  return rows<{ id: string; credit_no: string; supplier_credit_note_no: string; credit_date: string; free_myr: string }>(sql`
    SELECT id, credit_no, supplier_credit_note_no, credit_date::text, (total_myr - amount_applied_myr)::text AS free_myr
    FROM supplier_credit_notes WHERE supplier_id = ${supplierId} AND status IN ('posted', 'partially_applied')
    ORDER BY credit_date, credit_no`);
}

/** Accounts a credit note line may credit: as for invoices, less the control accounts and fixed-asset accounts the service refuses. */
export async function creditAccountOptions() {
  return (
    await rows<{ code: string; name: string }>(sql`
      SELECT code, name FROM accounts
      WHERE is_active AND type IN ('asset', 'liability', 'expense') AND code NOT IN ('1100', '1200', '2000') AND COALESCE(subtype, '') <> 'fixed_asset'
      ORDER BY code`)
  ).map((a) => ({ value: a.code, label: `${a.code} ${a.name}` }));
}

/** Posted invoices from a supplier that a credit note can name (paid ones too: a credit on a paid invoice stays unused). */
export async function creditableInvoices(supplierId: string) {
  return rows<{ id: string; supplier_invoice_no: string; internal_no: string; invoice_date: string; currency: string; exchange_rate: string; status: string; outstanding: string; goods_receipt_id: string | null }>(sql`
    SELECT id, supplier_invoice_no, internal_no, invoice_date::text, currency, exchange_rate::text, status, (total_myr - amount_paid_myr)::text AS outstanding, goods_receipt_id
    FROM supplier_invoices WHERE supplier_id = ${supplierId} AND status IN ('posted', 'partially_paid', 'paid')
    ORDER BY invoice_date DESC, internal_no DESC LIMIT 200`);
}
