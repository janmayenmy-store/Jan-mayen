import { and, asc, desc, eq, inArray, sql, type SQL } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { likeTerm } from "@/lib/page";
import { supplierPerformance } from "./purchasing";

/** "Product — Variant", or just the product when it has a single default variant. */
export const variantLabel = sql<string>`CASE WHEN ${schema.variants.title} = 'Default Title' THEN ${schema.products.title} ELSE ${schema.products.title} || ' — ' || ${schema.variants.title} END`;

export const supplierOptions = (activeOnly = true) =>
  db()
    .select({ value: schema.suppliers.id, label: sql<string>`${schema.suppliers.name} || ' (' || ${schema.suppliers.code} || ')'`, currency: schema.suppliers.currency })
    .from(schema.suppliers)
    .where(activeOnly ? eq(schema.suppliers.isActive, true) : undefined)
    .orderBy(asc(schema.suppliers.name));

export const warehouseOptions = () =>
  db()
    .select({ value: schema.warehouses.id, label: schema.warehouses.name, type: schema.warehouses.type, isDefault: schema.warehouses.isDefault })
    .from(schema.warehouses)
    .where(eq(schema.warehouses.isActive, true))
    .orderBy(desc(schema.warehouses.isDefault), asc(schema.warehouses.name));

/** Accounts a supplier invoice line may be charged to: assets, liabilities (e.g. 2100 GRNI) and expenses. */
export const invoiceAccountOptions = () =>
  db()
    .select({ value: schema.accounts.code, label: sql<string>`${schema.accounts.code} || ' ' || ${schema.accounts.name}` })
    .from(schema.accounts)
    .where(and(eq(schema.accounts.isActive, true), inArray(schema.accounts.type, ["asset", "liability", "expense"])))
    .orderBy(asc(schema.accounts.code));

export async function listSuppliers(f: { q?: string; status?: string }) {
  const conds: SQL[] = [];
  if (f.q) conds.push(sql`(${schema.suppliers.name} ILIKE ${likeTerm(f.q)} OR ${schema.suppliers.code} ILIKE ${likeTerm(f.q)} OR ${schema.suppliers.contactName} ILIKE ${likeTerm(f.q)})`);
  if (f.status === "inactive") conds.push(eq(schema.suppliers.isActive, false));
  else if (f.status === "active") conds.push(eq(schema.suppliers.isActive, true));
  const [rows, perf] = await Promise.all([
    db().select().from(schema.suppliers).where(and(...conds)).orderBy(asc(schema.suppliers.name)),
    supplierPerformance(),
  ]);
  const byId = new Map(perf.map((p) => [p.id, p]));
  return rows.map((s) => ({ ...s, perf: byId.get(s.id) ?? null }));
}

export async function purchasingOverview() {
  const r = (
    await db().execute(sql`
      SELECT
        (SELECT COUNT(*) FROM purchase_requisitions WHERE status = 'submitted')::int AS requisitions_pending,
        (SELECT COUNT(*) FROM purchase_orders WHERE status = 'draft')::int AS po_draft,
        (SELECT COUNT(*) FROM purchase_orders WHERE status IN ('approved', 'sent', 'partially_received'))::int AS po_open,
        (SELECT COALESCE(SUM((l.quantity - l.quantity_received) * l.unit_cost * p.exchange_rate), 0)
           FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.purchase_order_id
           WHERE p.status IN ('approved', 'sent', 'partially_received') AND l.quantity > l.quantity_received) AS on_order_value,
        (SELECT COALESCE(SUM(l.quantity - l.quantity_received), 0)
           FROM purchase_order_lines l JOIN purchase_orders p ON p.id = l.purchase_order_id
           WHERE p.status IN ('approved', 'sent', 'partially_received') AND l.quantity > l.quantity_received)::int AS on_order_units,
        (SELECT COUNT(*) FROM purchase_orders WHERE status IN ('approved', 'sent', 'partially_received') AND expected_date < CURRENT_DATE)::int AS po_late,
        (SELECT COUNT(*) FROM goods_receipts WHERE status = 'draft')::int AS grn_draft,
        (SELECT COUNT(*) FROM supplier_invoices WHERE status = 'draft')::int AS invoices_draft,
        (SELECT COALESCE(SUM(total_myr - amount_paid_myr), 0) FROM supplier_invoices WHERE status IN ('posted', 'partially_paid')) AS payables,
        (SELECT COALESCE(SUM(total_myr - amount_paid_myr), 0) FROM supplier_invoices WHERE status IN ('posted', 'partially_paid') AND due_date < CURRENT_DATE) AS overdue,
        (SELECT COALESCE(SUM(total_myr - amount_paid_myr), 0) FROM supplier_invoices WHERE status IN ('posted', 'partially_paid') AND due_date BETWEEN CURRENT_DATE AND CURRENT_DATE + 7) AS due_7d
    `)
  ).rows[0] as Record<string, string | number>;
  const n = (k: string) => Number(r[k] ?? 0);
  return {
    requisitionsPending: n("requisitions_pending"),
    poDraft: n("po_draft"),
    poOpen: n("po_open"),
    onOrderValue: n("on_order_value"),
    onOrderUnits: n("on_order_units"),
    poLate: n("po_late"),
    grnDraft: n("grn_draft"),
    invoicesDraft: n("invoices_draft"),
    payables: n("payables"),
    overdue: n("overdue"),
    due7d: n("due_7d"),
  };
}

export async function goodsReceivedNotInvoiced() {
  const [r] = (
    await db().execute(sql`
      SELECT COALESCE(SUM(jl.credit - jl.debit), 0) AS balance
      FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id JOIN journal_entries je ON je.id = jl.journal_entry_id
      WHERE a.code = '2100' AND je.status = 'posted'`)
  ).rows as { balance: string }[];
  return Number(r?.balance ?? 0);
}

/* ───────────── Requisitions ───────────── */

export async function listRequisitions(f: { status?: string } = {}) {
  return (
    await db().execute(sql`
      SELECT r.id, r.requisition_no, r.status, r.needed_by, r.note, r.created_at, u.name AS requested_by,
             COUNT(l.id)::int AS lines, COALESCE(SUM(l.quantity), 0)::int AS units,
             SUM(l.quantity * l.estimated_unit_cost) AS estimate
      FROM purchase_requisitions r
      LEFT JOIN users u ON u.id = r.requested_by
      LEFT JOIN purchase_requisition_lines l ON l.requisition_id = r.id
      WHERE ${f.status ? sql`r.status = ${f.status}` : sql`true`}
      GROUP BY r.id, u.name
      ORDER BY r.created_at DESC LIMIT 300`)
  ).rows as { id: string; requisition_no: string; status: string; needed_by: string | null; note: string | null; created_at: Date; requested_by: string | null; lines: number; units: number; estimate: string | null }[];
}

export async function requisitionDetail(id: string) {
  const [r] = await db().select().from(schema.purchaseRequisitions).where(eq(schema.purchaseRequisitions.id, id)).limit(1);
  if (!r) return null;
  const [lines, people, pos] = await Promise.all([
    db()
      .select({
        id: schema.purchaseRequisitionLines.id,
        variantId: schema.purchaseRequisitionLines.variantId,
        label: variantLabel,
        sku: schema.variants.sku,
        quantity: schema.purchaseRequisitionLines.quantity,
        estimatedUnitCost: schema.purchaseRequisitionLines.estimatedUnitCost,
        note: schema.purchaseRequisitionLines.note,
        supplier: sql<string | null>`COALESCE(ls.name, vs.name, ps.name)`,
        supplierSource: sql<string | null>`CASE WHEN ls.id IS NOT NULL THEN 'line' WHEN vs.id IS NOT NULL THEN 'variant' WHEN ps.id IS NOT NULL THEN 'product' END`,
      })
      .from(schema.purchaseRequisitionLines)
      .innerJoin(schema.variants, eq(schema.variants.id, schema.purchaseRequisitionLines.variantId))
      .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
      .leftJoin(sql`suppliers ls`, sql`ls.id = ${schema.purchaseRequisitionLines.supplierId}`)
      .leftJoin(sql`suppliers vs`, sql`vs.id = ${schema.variants.preferredSupplierId}`)
      .leftJoin(sql`suppliers ps`, sql`ps.id = ${schema.products.defaultSupplierId}`)
      .where(eq(schema.purchaseRequisitionLines.requisitionId, id)),
    db()
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .where(inArray(schema.users.id, [r.requestedBy, r.approvedBy].filter((x): x is string => !!x).concat(["00000000-0000-0000-0000-000000000000"]))),
    db().select({ id: schema.purchaseOrders.id, poNo: schema.purchaseOrders.poNo, status: schema.purchaseOrders.status }).from(schema.purchaseOrders).where(eq(schema.purchaseOrders.requisitionId, id)),
  ]);
  const name = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? null;
  return { ...r, requestedByName: name(r.requestedBy), approvedByName: name(r.approvedBy), lines, purchaseOrders: pos };
}

/* ───────────── Purchase orders ───────────── */

export async function listOrders(f: { status?: string; supplierId?: string; q?: string } = {}) {
  const conds: SQL[] = [];
  if (f.status === "open") conds.push(sql`p.status IN ('approved', 'sent', 'partially_received')`);
  else if (f.status) conds.push(sql`p.status = ${f.status}`);
  if (f.supplierId) conds.push(sql`p.supplier_id = ${f.supplierId}`);
  if (f.q) conds.push(sql`(p.po_no ILIKE ${likeTerm(f.q)} OR s.name ILIKE ${likeTerm(f.q)})`);
  return (
    await db().execute(sql`
      SELECT p.id, p.po_no, p.status, p.order_date, p.expected_date, p.currency, p.exchange_rate, s.id AS supplier_id, s.name AS supplier,
             COALESCE(SUM(l.quantity), 0)::int AS ordered, COALESCE(SUM(l.quantity_received), 0)::int AS received,
             COALESCE(SUM(l.quantity * l.unit_cost), 0) AS total, COALESCE(SUM(l.quantity * l.unit_cost), 0) * p.exchange_rate AS total_myr
      FROM purchase_orders p JOIN suppliers s ON s.id = p.supplier_id
      LEFT JOIN purchase_order_lines l ON l.purchase_order_id = p.id
      WHERE ${conds.length ? sql.join(conds, sql` AND `) : sql`true`}
      GROUP BY p.id, s.id
      ORDER BY p.order_date DESC, p.po_no DESC LIMIT 300`)
  ).rows as {
    id: string;
    po_no: string;
    status: string;
    order_date: string;
    expected_date: string | null;
    currency: string;
    exchange_rate: string;
    supplier_id: string;
    supplier: string;
    ordered: number;
    received: number;
    total: string;
    total_myr: string;
  }[];
}

export async function orderLines(poId: string) {
  return db()
    .select({
      id: schema.purchaseOrderLines.id,
      variantId: schema.purchaseOrderLines.variantId,
      productId: schema.products.id,
      label: variantLabel,
      sku: schema.variants.sku,
      size: schema.variants.size,
      color: schema.variants.color,
      description: schema.purchaseOrderLines.description,
      quantity: schema.purchaseOrderLines.quantity,
      quantityReceived: schema.purchaseOrderLines.quantityReceived,
      unitCost: schema.purchaseOrderLines.unitCost,
    })
    .from(schema.purchaseOrderLines)
    .innerJoin(schema.variants, eq(schema.variants.id, schema.purchaseOrderLines.variantId))
    .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
    .where(eq(schema.purchaseOrderLines.purchaseOrderId, poId))
    .orderBy(asc(schema.products.title), asc(schema.variants.position));
}

export async function orderDetail(id: string) {
  const [row] = await db()
    .select({ po: schema.purchaseOrders, supplier: schema.suppliers })
    .from(schema.purchaseOrders)
    .innerJoin(schema.suppliers, eq(schema.suppliers.id, schema.purchaseOrders.supplierId))
    .where(eq(schema.purchaseOrders.id, id))
    .limit(1);
  if (!row) return null;
  const [lines, receipts, invoices, people, requisition] = await Promise.all([
    orderLines(id),
    db()
      .select({ id: schema.goodsReceipts.id, grnNo: schema.goodsReceipts.grnNo, status: schema.goodsReceipts.status, receivedDate: schema.goodsReceipts.receivedDate, warehouse: schema.warehouses.name })
      .from(schema.goodsReceipts)
      .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.goodsReceipts.warehouseId))
      .where(eq(schema.goodsReceipts.purchaseOrderId, id))
      .orderBy(desc(schema.goodsReceipts.receivedDate)),
    db()
      .select({ id: schema.supplierInvoices.id, internalNo: schema.supplierInvoices.internalNo, supplierInvoiceNo: schema.supplierInvoices.supplierInvoiceNo, status: schema.supplierInvoices.status, totalMyr: schema.supplierInvoices.totalMyr })
      .from(schema.supplierInvoices)
      .where(eq(schema.supplierInvoices.purchaseOrderId, id)),
    db()
      .select({ id: schema.users.id, name: schema.users.name })
      .from(schema.users)
      .where(inArray(schema.users.id, [row.po.createdBy, row.po.approvedBy].filter((x): x is string => !!x).concat(["00000000-0000-0000-0000-000000000000"]))),
    row.po.requisitionId
      ? db().select({ id: schema.purchaseRequisitions.id, no: schema.purchaseRequisitions.requisitionNo }).from(schema.purchaseRequisitions).where(eq(schema.purchaseRequisitions.id, row.po.requisitionId)).then((r) => r[0] ?? null)
      : Promise.resolve(null),
  ]);
  const name = (uid: string | null) => people.find((p) => p.id === uid)?.name ?? null;
  return { ...row, lines, receipts, invoices, createdByName: name(row.po.createdBy), approvedByName: name(row.po.approvedBy), requisition };
}

/* ───────────── Goods receipts ───────────── */

export async function listReceipts(f: { status?: string } = {}) {
  return (
    await db().execute(sql`
      SELECT g.id, g.grn_no, g.status, g.received_date, w.name AS warehouse, p.id AS po_id, p.po_no, s.name AS supplier,
             COALESCE((SELECT SUM(quantity) FROM goods_receipt_lines gl WHERE gl.goods_receipt_id = g.id), 0)::int AS units,
             COALESCE((SELECT SUM(quantity * (unit_cost_myr + COALESCE(landed_cost_per_unit, 0))) FROM goods_receipt_lines gl WHERE gl.goods_receipt_id = g.id), 0) AS value,
             COALESCE((SELECT SUM(amount) FROM landed_cost_charges c WHERE c.goods_receipt_id = g.id), 0) AS charges
      FROM goods_receipts g JOIN purchase_orders p ON p.id = g.purchase_order_id JOIN suppliers s ON s.id = p.supplier_id JOIN warehouses w ON w.id = g.warehouse_id
      WHERE ${f.status ? sql`g.status = ${f.status}` : sql`true`}
      ORDER BY g.received_date DESC, g.grn_no DESC LIMIT 300`)
  ).rows as { id: string; grn_no: string; status: string; received_date: string; warehouse: string; po_id: string; po_no: string; supplier: string; units: number; value: string; charges: string }[];
}

export async function receiptDetail(id: string) {
  const [row] = await db()
    .select({ grn: schema.goodsReceipts, po: schema.purchaseOrders, supplier: schema.suppliers, warehouse: schema.warehouses })
    .from(schema.goodsReceipts)
    .innerJoin(schema.purchaseOrders, eq(schema.purchaseOrders.id, schema.goodsReceipts.purchaseOrderId))
    .innerJoin(schema.suppliers, eq(schema.suppliers.id, schema.purchaseOrders.supplierId))
    .innerJoin(schema.warehouses, eq(schema.warehouses.id, schema.goodsReceipts.warehouseId))
    .where(eq(schema.goodsReceipts.id, id))
    .limit(1);
  if (!row) return null;
  const [lines, charges, invoices] = await Promise.all([
    db()
      .select({
        id: schema.goodsReceiptLines.id,
        label: variantLabel,
        sku: schema.variants.sku,
        weightGrams: schema.variants.weightGrams,
        quantity: schema.goodsReceiptLines.quantity,
        unitCostMyr: schema.goodsReceiptLines.unitCostMyr,
        landedCostPerUnit: schema.goodsReceiptLines.landedCostPerUnit,
        ordered: schema.purchaseOrderLines.quantity,
        receivedOnPo: schema.purchaseOrderLines.quantityReceived,
      })
      .from(schema.goodsReceiptLines)
      .innerJoin(schema.variants, eq(schema.variants.id, schema.goodsReceiptLines.variantId))
      .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
      .innerJoin(schema.purchaseOrderLines, eq(schema.purchaseOrderLines.id, schema.goodsReceiptLines.purchaseOrderLineId))
      .where(eq(schema.goodsReceiptLines.goodsReceiptId, id))
      .orderBy(asc(schema.products.title), asc(schema.variants.position)),
    db()
      .select({ id: schema.landedCostCharges.id, chargeType: schema.landedCostCharges.chargeType, description: schema.landedCostCharges.description, amount: schema.landedCostCharges.amount, allocationMethod: schema.landedCostCharges.allocationMethod, supplierId: schema.landedCostCharges.supplierId, supplier: schema.suppliers.name })
      .from(schema.landedCostCharges)
      .leftJoin(schema.suppliers, eq(schema.suppliers.id, schema.landedCostCharges.supplierId))
      .where(eq(schema.landedCostCharges.goodsReceiptId, id)),
    db().select({ id: schema.supplierInvoices.id, internalNo: schema.supplierInvoices.internalNo, status: schema.supplierInvoices.status }).from(schema.supplierInvoices).where(eq(schema.supplierInvoices.goodsReceiptId, id)),
  ]);
  return { ...row, lines, charges, invoices };
}

/** Posted receipts not yet matched to a supplier invoice, for "invoice from receipt". */
export async function uninvoicedReceipts() {
  return (
    await db().execute(sql`
      SELECT g.id, g.grn_no, g.received_date, p.po_no, s.id AS supplier_id, s.name AS supplier
      FROM goods_receipts g JOIN purchase_orders p ON p.id = g.purchase_order_id JOIN suppliers s ON s.id = p.supplier_id
      WHERE g.status = 'posted' AND NOT EXISTS (SELECT 1 FROM supplier_invoices i WHERE i.goods_receipt_id = g.id AND i.status <> 'void')
      ORDER BY g.received_date DESC LIMIT 100`)
  ).rows as { id: string; grn_no: string; received_date: string; po_no: string; supplier_id: string; supplier: string }[];
}

/* ───────────── Supplier invoices & payments ───────────── */

export async function listInvoices(f: { status?: string; supplierId?: string } = {}) {
  const conds: SQL[] = [];
  if (f.status === "open") conds.push(sql`i.status IN ('posted', 'partially_paid')`);
  else if (f.status === "overdue") conds.push(sql`i.status IN ('posted', 'partially_paid') AND i.due_date < CURRENT_DATE`);
  else if (f.status) conds.push(sql`i.status = ${f.status}`);
  if (f.supplierId) conds.push(sql`i.supplier_id = ${f.supplierId}`);
  return (
    await db().execute(sql`
      SELECT i.id, i.internal_no, i.supplier_invoice_no, i.status, i.invoice_date, i.due_date, i.currency, i.total, i.total_myr, i.amount_paid_myr,
             s.id AS supplier_id, s.name AS supplier, p.po_no, g.grn_no
      FROM supplier_invoices i JOIN suppliers s ON s.id = i.supplier_id
      LEFT JOIN purchase_orders p ON p.id = i.purchase_order_id LEFT JOIN goods_receipts g ON g.id = i.goods_receipt_id
      WHERE ${conds.length ? sql.join(conds, sql` AND `) : sql`true`}
      ORDER BY i.invoice_date DESC, i.internal_no DESC LIMIT 300`)
  ).rows as {
    id: string;
    internal_no: string;
    supplier_invoice_no: string;
    status: string;
    invoice_date: string;
    due_date: string;
    currency: string;
    total: string;
    total_myr: string;
    amount_paid_myr: string;
    supplier_id: string;
    supplier: string;
    po_no: string | null;
    grn_no: string | null;
  }[];
}

export async function invoiceDetail(id: string) {
  const [row] = await db()
    .select({ inv: schema.supplierInvoices, supplier: schema.suppliers })
    .from(schema.supplierInvoices)
    .innerJoin(schema.suppliers, eq(schema.suppliers.id, schema.supplierInvoices.supplierId))
    .where(eq(schema.supplierInvoices.id, id))
    .limit(1);
  if (!row) return null;
  const [lines, payments, po, grn] = await Promise.all([
    db()
      .select({ id: schema.supplierInvoiceLines.id, description: schema.supplierInvoiceLines.description, accountCode: schema.accounts.code, accountName: schema.accounts.name, quantity: schema.supplierInvoiceLines.quantity, unitPrice: schema.supplierInvoiceLines.unitPrice, amount: schema.supplierInvoiceLines.amount, taxCode: schema.supplierInvoiceLines.taxCode })
      .from(schema.supplierInvoiceLines)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.supplierInvoiceLines.accountId))
      .where(eq(schema.supplierInvoiceLines.supplierInvoiceId, id)),
    db()
      .select({ id: schema.supplierPayments.id, paymentNo: schema.supplierPayments.paymentNo, date: schema.supplierPayments.paymentDate, amount: schema.supplierPaymentAllocations.amountMyr, reference: schema.supplierPayments.reference })
      .from(schema.supplierPaymentAllocations)
      .innerJoin(schema.supplierPayments, eq(schema.supplierPayments.id, schema.supplierPaymentAllocations.paymentId))
      .where(and(eq(schema.supplierPaymentAllocations.supplierInvoiceId, id), eq(schema.supplierPayments.status, "posted")))
      .orderBy(asc(schema.supplierPayments.paymentDate)),
    row.inv.purchaseOrderId ? db().select({ id: schema.purchaseOrders.id, no: schema.purchaseOrders.poNo }).from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, row.inv.purchaseOrderId)).then((r) => r[0] ?? null) : Promise.resolve(null),
    row.inv.goodsReceiptId ? db().select({ id: schema.goodsReceipts.id, no: schema.goodsReceipts.grnNo }).from(schema.goodsReceipts).where(eq(schema.goodsReceipts.id, row.inv.goodsReceiptId)).then((r) => r[0] ?? null) : Promise.resolve(null),
  ]);
  return { ...row, lines, payments, po, grn };
}

/** Posted, unpaid invoices for the payment form. */
export async function openInvoices(supplierId?: string) {
  return (
    await db().execute(sql`
      SELECT i.id, i.supplier_id, i.internal_no, i.supplier_invoice_no, i.invoice_date, i.due_date, i.total_myr, i.amount_paid_myr, (i.total_myr - i.amount_paid_myr) AS outstanding,
             i.currency, i.total
      FROM supplier_invoices i
      WHERE i.status IN ('posted', 'partially_paid') ${supplierId ? sql`AND i.supplier_id = ${supplierId}` : sql``}
      ORDER BY i.due_date, i.internal_no`)
  ).rows as { id: string; supplier_id: string; internal_no: string; supplier_invoice_no: string; invoice_date: string; due_date: string; total_myr: string; amount_paid_myr: string; outstanding: string; currency: string; total: string }[];
}

export async function listPayments(f: { supplierId?: string } = {}) {
  return (
    await db().execute(sql`
      SELECT p.id, p.payment_no, p.payment_date, p.amount_myr, p.reference, p.note, p.status, p.void_reason, s.id AS supplier_id, s.name AS supplier, b.name AS bank,
             (SELECT v.id FROM payment_vouchers v WHERE v.source_type = 'supplier_payment' AND v.source_id = p.id::text LIMIT 1) AS voucher_id,
             (SELECT v.voucher_no FROM payment_vouchers v WHERE v.source_type = 'supplier_payment' AND v.source_id = p.id::text LIMIT 1) AS voucher_no,
             COALESCE((SELECT SUM(a.amount_myr) FROM supplier_payment_allocations a WHERE a.payment_id = p.id), 0) AS allocated,
             (SELECT string_agg(i.supplier_invoice_no, ', ' ORDER BY i.supplier_invoice_no) FROM supplier_payment_allocations a JOIN supplier_invoices i ON i.id = a.supplier_invoice_id WHERE a.payment_id = p.id) AS invoices
      FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id JOIN bank_accounts b ON b.id = p.bank_account_id
      WHERE ${f.supplierId ? sql`p.supplier_id = ${f.supplierId}` : sql`true`}
      ORDER BY p.payment_date DESC, p.payment_no DESC LIMIT 300`)
  ).rows as {
    id: string;
    payment_no: string;
    voucher_id: string | null;
    voucher_no: string | null;
    payment_date: string;
    amount_myr: string;
    reference: string | null;
    note: string | null;
    status: "posted" | "void";
    void_reason: string | null;
    supplier_id: string;
    supplier: string;
    bank: string;
    allocated: string;
    invoices: string | null;
  }[];
}

/** A supplier payment with what is still unallocated, for the allocate screen. */
export async function paymentForAllocation(id: string) {
  const [p] = (
    await db().execute(sql`
      SELECT p.id, p.payment_no, p.payment_date, p.amount_myr, p.reference, p.supplier_id, s.name AS supplier,
             p.amount_myr - COALESCE((SELECT SUM(a.amount_myr) FROM supplier_payment_allocations a WHERE a.payment_id = p.id), 0) AS unallocated
      FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id
      WHERE p.id = ${id} AND p.status = 'posted'`)
  ).rows as { id: string; payment_no: string; payment_date: string; amount_myr: string; reference: string | null; supplier_id: string; supplier: string; unallocated: string }[];
  return p ?? null;
}
