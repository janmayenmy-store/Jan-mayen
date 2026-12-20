/**
 * Control account reconciliations (audit finding C2, gate 1: "GL equals each subledger").
 *
 * Each control account in the ledger is compared with the list it summarises:
 *
 *   1100 Receivables   = outstanding on posted Shopify orders + manual adjustments naming a customer
 *   2000 Payables      = open supplier invoices − unallocated supplier payments + manual adjustments naming a
 *                        supplier + unpaid supplier expenses recorded before they became supplier invoices
 *   1200 Inventory     = stock valuation (on hand × average cost) − timing items listed below
 *
 * The subledger side is built from the documents (invoices, payments, orders, stock levels), not from the
 * ledger, so a posting that is missing, doubled or made to the wrong account shows as a difference. Manual
 * journals are the one ledger-sourced item: they now must name the supplier or customer, and are listed apart.
 *
 * Reconciliations are as at now: documents hold their current state, not their state on a past date.
 *   1500 Fixed assets  = cost of assets in the register + supplier-invoice lines on asset accounts not yet
 *                        registered
 *   1510 Accumulated   = depreciation in the register (opening + runs + disposal catch-ups) of assets held
 *
 * GRNI (2100) is not reconciled here yet; it is listed as a known gap in the Phase 0 notes.
 */
import { sql } from "drizzle-orm";
import { db } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { toSen } from "@/lib/money";
import { inventoryValuation } from "./analytics/inventory";
import { openingInventoryPreview } from "./accounting";
import { unpostedShopifyStockDays } from "./stock-posting";
import { registerTotals, unregisteredInvoiceLines } from "./fixed-assets-queries";

export type ReconItem = { label: string; amountSen: number; detail?: string };
export type Reconciliation = {
  key: "receivables" | "payables" | "inventory" | "asset_cost" | "asset_depreciation";
  code: string;
  name: string;
  /** Ledger balance in the account's natural sign (debit for 1100/1200, credit for 2000). */
  glSen: number;
  subledgerLabel: string;
  subledgerSen: number;
  /** Signed items that take the subledger to the ledger: gl = subledger + Σ items + difference. */
  items: ReconItem[];
  differenceSen: number;
  /** Largest difference accepted as unit-cost rounding (inventory only). */
  toleranceSen: number;
  status: "nil" | "rounding" | "difference";
};

const num = (v: unknown) => toSen(Number(v ?? 0));
const statusOf = (diff: number, tolerance = 0): Reconciliation["status"] => (diff === 0 ? "nil" : Math.abs(diff) <= tolerance ? "rounding" : "difference");

async function glBalance(code: string, sign: 1 | -1) {
  const r = await db().execute<{ net: string | null }>(sql`
    SELECT SUM(l.debit - l.credit) AS net
    FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
    WHERE a.code = ${code} AND e.status = 'posted'`);
  return sign * num(r.rows[0]?.net) || 0; // never -0
}

/* ───────────────────────────── Payables ───────────────────────────── */

export type PayablesRow = {
  supplierId: string | null;
  supplier: string;
  openInvoicesSen: number;
  unallocatedSen: number;
  /** Posted supplier credit notes not yet used on invoices or refunded. */
  unappliedCreditSen: number;
  manualSen: number;
  legacyExpenseSen: number;
  glSen: number;
  differenceSen: number;
};

export async function payablesDetail(): Promise<PayablesRow[]> {
  const res = await db().execute<Record<string, string | null>>(sql`
    WITH inv AS (
      SELECT supplier_id, SUM(total_myr - amount_paid_myr) AS open
      FROM supplier_invoices WHERE status IN ('posted', 'partially_paid', 'paid') GROUP BY supplier_id
    ),
    pay AS (
      SELECT p.supplier_id, SUM(p.amount_myr - COALESCE(a.allocated, 0)) AS unallocated
      FROM supplier_payments p
      LEFT JOIN (SELECT payment_id, SUM(amount_myr) AS allocated FROM supplier_payment_allocations GROUP BY payment_id) a ON a.payment_id = p.id
      WHERE p.status = 'posted'
      GROUP BY p.supplier_id
    ),
    credit AS (
      SELECT supplier_id, SUM(total_myr - amount_applied_myr) AS unapplied
      FROM supplier_credit_notes WHERE status IN ('posted', 'partially_applied', 'applied') GROUP BY supplier_id
    ),
    gl AS (
      SELECT l.supplier_id,
             SUM(l.credit - l.debit) AS gl,
             SUM(l.credit - l.debit) FILTER (WHERE e.source_type = 'manual') AS manual
      FROM journal_lines l JOIN accounts ac ON ac.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
      WHERE ac.code = ${ACC.payable} AND e.status = 'posted'
      GROUP BY l.supplier_id
    ),
    legacy AS (
      SELECT x.supplier_id, SUM(x.total) AS legacy
      FROM expenses x
      WHERE x.status = 'posted' AND x.payment_method = 'unpaid' AND x.supplier_id IS NOT NULL AND x.supplier_invoice_id IS NULL
        AND EXISTS (SELECT 1 FROM journal_entries je WHERE je.source_type = 'expense' AND je.source_id = x.id::text AND je.source_event = 'main')
      GROUP BY x.supplier_id
    ),
    ids AS (
      SELECT supplier_id FROM inv UNION SELECT supplier_id FROM pay UNION SELECT supplier_id FROM credit UNION SELECT supplier_id FROM gl UNION SELECT supplier_id FROM legacy
    )
    SELECT ids.supplier_id, COALESCE(s.name, 'No supplier named') AS supplier,
           COALESCE(inv.open, 0) AS open, COALESCE(pay.unallocated, 0) AS unallocated, COALESCE(credit.unapplied, 0) AS unapplied, COALESCE(gl.manual, 0) AS manual,
           COALESCE(legacy.legacy, 0) AS legacy, COALESCE(gl.gl, 0) AS gl
    FROM ids
    LEFT JOIN suppliers s ON s.id = ids.supplier_id
    LEFT JOIN inv ON inv.supplier_id IS NOT DISTINCT FROM ids.supplier_id
    LEFT JOIN pay ON pay.supplier_id IS NOT DISTINCT FROM ids.supplier_id
    LEFT JOIN credit ON credit.supplier_id IS NOT DISTINCT FROM ids.supplier_id
    LEFT JOIN gl ON gl.supplier_id IS NOT DISTINCT FROM ids.supplier_id
    LEFT JOIN legacy ON legacy.supplier_id IS NOT DISTINCT FROM ids.supplier_id
    ORDER BY supplier`);
  return res.rows
    .map((r) => {
      const row = {
        supplierId: r.supplier_id,
        supplier: r.supplier as string,
        openInvoicesSen: num(r.open),
        unallocatedSen: num(r.unallocated),
        unappliedCreditSen: num(r.unapplied),
        manualSen: num(r.manual),
        legacyExpenseSen: num(r.legacy),
        glSen: num(r.gl),
        differenceSen: 0,
      };
      row.differenceSen = row.glSen - (row.openInvoicesSen - row.unallocatedSen - row.unappliedCreditSen + row.manualSen + row.legacyExpenseSen);
      return row;
    })
    .filter((r) => r.openInvoicesSen || r.unallocatedSen || r.unappliedCreditSen || r.manualSen || r.legacyExpenseSen || r.glSen || r.differenceSen);
}

export async function reconcilePayables(): Promise<Reconciliation & { rows: PayablesRow[] }> {
  const rows = await payablesDetail();
  const glSen = await glBalance(ACC.payable, -1);
  const sum = (k: keyof PayablesRow) => rows.reduce((a, r) => a + (r[k] as number), 0);
  const subledgerSen = sum("openInvoicesSen") - sum("unallocatedSen") - sum("unappliedCreditSen");
  const items: ReconItem[] = [];
  if (sum("manualSen")) items.push({ label: "Manual journals naming a supplier", amountSen: sum("manualSen") });
  const legacy = rows.filter((r) => r.legacyExpenseSen);
  if (legacy.length) {
    items.push({
      label: "Unpaid supplier expenses recorded before they became supplier invoices",
      amountSen: sum("legacyExpenseSen"),
      detail: "Convert them to supplier invoices so they can be paid and allocated under Purchasing",
    });
  }
  const differenceSen = glSen - subledgerSen - items.reduce((a, i) => a + i.amountSen, 0);
  return {
    key: "payables",
    code: ACC.payable,
    name: "Accounts payable",
    glSen,
    subledgerLabel: "Open supplier invoices less unallocated payments and unused credit notes",
    subledgerSen,
    items,
    differenceSen,
    toleranceSen: 0,
    status: statusOf(differenceSen),
    rows,
  };
}

/* ───────────────────────────── Receivables ───────────────────────────── */

export type ReceivablesDifference = { orderId: string | null; orderNumber: string; outstandingSen: number; glSen: number; differenceSen: number };

export async function reconcileReceivables(): Promise<
  Reconciliation & { differences: ReceivablesDifference[]; otherPostingsSen: number; unposted: { orders: number; outstandingSen: number }; manualByCustomer: { customer: string; amountSen: number }[] }
> {
  const glSen = await glBalance(ACC.receivable, 1);
  // Ledger 1100 per order, through the Shopify ids the postings carry; everything else by source.
  const perOrder = await db().execute<Record<string, string | null>>(sql`
    WITH gl AS (
      SELECT COALESCE(o.id, r.order_id, t.order_id) AS order_id, SUM(l.debit - l.credit) AS net
      FROM journal_lines l
      JOIN accounts ac ON ac.id = l.account_id
      JOIN journal_entries e ON e.id = l.journal_entry_id
      LEFT JOIN orders o ON e.source_type = 'shopify_order' AND o.shopify_id = e.source_id
      LEFT JOIN order_refunds r ON e.source_type = 'shopify_refund' AND r.shopify_id = e.source_id
      LEFT JOIN order_transactions t ON e.source_type = 'shopify_transaction' AND t.shopify_id = e.source_id
      WHERE ac.code = ${ACC.receivable} AND e.status = 'posted' AND e.source_type IN ('shopify_order', 'shopify_refund', 'shopify_transaction')
      GROUP BY 1
    ),
    posted AS (
      SELECT DISTINCT o.id FROM orders o JOIN journal_entries e ON e.source_type = 'shopify_order' AND e.source_id = o.shopify_id AND e.source_event LIKE 'sale%'
    ),
    sub AS (
      SELECT o.id AS order_id, (o.current_total - o.amount_received) AS outstanding
      FROM orders o JOIN posted p ON p.id = o.id
      WHERE NOT o.is_excluded
    )
    SELECT COALESCE(sub.order_id, gl.order_id) AS order_id, o.order_number,
           COALESCE(sub.outstanding, 0) AS outstanding, COALESCE(gl.net, 0) AS gl
    FROM sub FULL JOIN gl ON gl.order_id = sub.order_id
    LEFT JOIN orders o ON o.id = COALESCE(sub.order_id, gl.order_id)`);
  let subledgerSen = 0;
  const differences: ReceivablesDifference[] = [];
  for (const r of perOrder.rows) {
    const outstandingSen = num(r.outstanding);
    const g = num(r.gl);
    subledgerSen += outstandingSen;
    if (outstandingSen !== g) differences.push({ orderId: r.order_id, orderNumber: (r.order_number as string | null) ?? "Unknown order", outstandingSen, glSen: g, differenceSen: g - outstandingSen });
  }
  differences.sort((a, b) => Math.abs(b.differenceSen) - Math.abs(a.differenceSen));

  const bySource = await db().execute<{ source_type: string; customer: string | null; net: string }>(sql`
    SELECT e.source_type, NULLIF(TRIM(COALESCE(c.first_name, '') || ' ' || COALESCE(c.last_name, '')), '') || COALESCE(' <' || c.email || '>', '') AS customer,
           SUM(l.debit - l.credit) AS net
    FROM journal_lines l JOIN accounts ac ON ac.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
    LEFT JOIN customers c ON c.id = l.customer_id
    WHERE ac.code = ${ACC.receivable} AND e.status = 'posted' AND e.source_type NOT IN ('shopify_order', 'shopify_refund', 'shopify_transaction')
    GROUP BY 1, 2`);
  const manualByCustomer = bySource.rows.filter((r) => r.source_type === "manual").map((r) => ({ customer: r.customer ?? "No customer named", amountSen: num(r.net) }));
  const manualSen = manualByCustomer.reduce((a, r) => a + r.amountSen, 0);
  const otherSen = bySource.rows.filter((r) => r.source_type !== "manual").reduce((a, r) => a + num(r.net), 0);

  const unpostedRes = await db().execute<{ orders: number; outstanding: string | null }>(sql`
    SELECT COUNT(*)::int AS orders, SUM(o.current_total - o.amount_received) AS outstanding
    FROM orders o
    WHERE NOT o.is_excluded AND o.shopify_id IS NOT NULL
      AND NOT EXISTS (SELECT 1 FROM journal_entries e WHERE e.source_type = 'shopify_order' AND e.source_id = o.shopify_id)`);
  const unposted = { orders: Number(unpostedRes.rows[0]?.orders ?? 0), outstandingSen: num(unpostedRes.rows[0]?.outstanding) };

  const items: ReconItem[] = [];
  if (manualSen) items.push({ label: "Manual journals naming a customer", amountSen: manualSen });
  // Postings to 1100 from any other source have no order or customer document behind them, so they are
  // reported but stay inside the difference.
  const differenceSen = glSen - subledgerSen - manualSen;
  return {
    key: "receivables",
    code: ACC.receivable,
    name: "Accounts receivable",
    glSen,
    subledgerLabel: "Outstanding on posted Shopify orders",
    subledgerSen,
    items,
    differenceSen,
    toleranceSen: 0,
    status: statusOf(differenceSen),
    differences: differences.slice(0, 100),
    otherPostingsSen: otherSen,
    unposted,
    manualByCustomer,
  };
}

/* ───────────────────────────── Inventory ───────────────────────────── */

export type UnshippedOrder = { orderId: string; orderNumber: string; costSen: number };

export async function reconcileInventory(): Promise<
  Reconciliation & { valuation: Awaited<ReturnType<typeof inventoryValuation>>; unshipped: UnshippedOrder[]; unpostedDays: Awaited<ReturnType<typeof unpostedShopifyStockDays>> }
> {
  const [glSen, valuation, opening, unpostedDays] = await Promise.all([glBalance(ACC.inventory, 1), inventoryValuation(), openingInventoryPreview(), unpostedShopifyStockDays()]);
  const valuationSen = toSen(valuation.value);

  // COGS is posted at the order date; Shopify moves the stock at fulfilment. Until then the ledger has already
  // relieved inventory that is still on the shelf. Per order: ledger 1200 from its COGS entries less the cost
  // of its stock movements (sales out, cancelled fulfilments and restocked returns back in).
  const unshippedRes = await db().execute<{ order_id: string; order_number: string; cost: string }>(sql`
    WITH gl AS (
      SELECT COALESCE(o.id, r.order_id) AS order_id, SUM(l.debit - l.credit) AS net
      FROM journal_lines l
      JOIN accounts ac ON ac.id = l.account_id
      JOIN journal_entries e ON e.id = l.journal_entry_id
      LEFT JOIN orders o ON e.source_type = 'shopify_order' AND o.shopify_id = e.source_id
      LEFT JOIN order_refunds r ON e.source_type = 'shopify_refund' AND r.shopify_id = e.source_id
      WHERE ac.code = ${ACC.inventory} AND e.status = 'posted' AND e.source_type IN ('shopify_order', 'shopify_refund')
      GROUP BY 1
    ),
    mv AS (
      SELECT COALESCE(CASE WHEN m.reference_type = 'order' THEN m.reference_id::uuid END, r.order_id) AS order_id,
             SUM(m.quantity * COALESCE(m.unit_cost, 0)) AS value
      FROM stock_movements m
      LEFT JOIN order_refunds r ON m.reference_type = 'refund' AND r.shopify_id = m.reference_id
      WHERE m.reference_type IN ('order', 'refund')
      GROUP BY 1
    )
    SELECT o.id AS order_id, o.order_number, ROUND(COALESCE(mv.value, 0) - COALESCE(gl.net, 0), 2) AS cost
    FROM gl FULL JOIN mv ON mv.order_id = gl.order_id
    JOIN orders o ON o.id = COALESCE(gl.order_id, mv.order_id)
    WHERE ROUND(COALESCE(mv.value, 0) - COALESCE(gl.net, 0), 2) <> 0`);
  const unshipped = unshippedRes.rows.map((r) => ({ orderId: r.order_id, orderNumber: r.order_number, costSen: num(r.cost) })).sort((a, b) => b.costSen - a.costSen);
  const unshippedSen = unshipped.reduce((a, r) => a + r.costSen, 0);
  const unpostedShopifySen = unpostedDays.reduce((a, d) => a + d.valueSen - d.postedSen, 0);
  const openingUnpostedSen = opening.posted ? 0 : toSen(opening.value);
  // Cost-only receipts and returns at Shopify locations: in the ledger already, in Shopify's on-hand not yet.
  const expectedRes = await db().execute<{ value: string | null; docs: string[] | null }>(sql`
    SELECT ROUND(SUM(e.quantity * COALESCE(v.avg_cost, v.shopify_unit_cost, e.unit_cost, 0)), 2) AS value,
           array_agg(DISTINCT e.reference_no ORDER BY e.reference_no) AS docs
    FROM shopify_expected_changes e JOIN variants v ON v.id = e.variant_id
    WHERE e.quantity <> 0`);
  const expectedSen = num(expectedRes.rows[0]?.value);
  const expectedDocs = expectedRes.rows[0]?.docs ?? [];

  const items: ReconItem[] = [];
  if (openingUnpostedSen) items.push({ label: "Opening stock not yet posted (Accounting → Opening inventory)", amountSen: -openingUnpostedSen });
  if (unshippedSen) items.push({ label: `Cost of ${unshipped.length} order(s) posted to COGS before the stock left (usually not yet shipped)`, amountSen: -unshippedSen });
  if (expectedSen) {
    items.push({
      label: "Costed on cost-only receipts or returns, not yet moved in Shopify",
      amountSen: expectedSen,
      detail: `${expectedDocs.slice(0, 5).join(", ")}${expectedDocs.length > 5 ? ` and ${expectedDocs.length - 5} more` : ""}: receive or remove the units in Shopify, then sync`,
    });
  }
  if (unpostedShopifySen) items.push({ label: `Stock changes made in Shopify on ${unpostedDays.length} day(s), not yet posted`, amountSen: -unpostedShopifySen, detail: "Post them with “Post unposted Shopify activity”" });

  const differenceSen = glSen - valuationSen - items.reduce((a, i) => a + i.amountSen, 0);
  // Average cost is held to 4 decimal places and values are rounded per line, so up to a sen per stocked
  // variant and location can separate the valuation from the ledger.
  const stockedRes = await db().execute<{ n: number }>(sql`SELECT COUNT(*)::int AS n FROM stock_levels s JOIN warehouses w ON w.id = s.warehouse_id WHERE w.is_active AND s.on_hand <> 0`);
  const toleranceSen = Number(stockedRes.rows[0]?.n ?? 0);
  return {
    key: "inventory",
    code: ACC.inventory,
    name: "Inventory",
    glSen,
    subledgerLabel: "Stock valuation (on hand × average cost)",
    subledgerSen: valuationSen,
    items,
    differenceSen,
    toleranceSen,
    status: statusOf(differenceSen, toleranceSen),
    valuation,
    unshipped: unshipped.slice(0, 50),
    unpostedDays,
  };
}

/* ───────────────────────────── Fixed assets ───────────────────────────── */

async function categoryAccountCodes() {
  const r = await db().execute<{ cost: string[] | null; accumulated: string[] | null }>(sql`
    SELECT array_agg(DISTINCT ca.code) AS cost, array_agg(DISTINCT aa.code) AS accumulated
    FROM asset_categories c JOIN accounts ca ON ca.id = c.cost_account_id JOIN accounts aa ON aa.id = c.accumulated_account_id`);
  return { cost: r.rows[0]?.cost ?? [], accumulated: r.rows[0]?.accumulated ?? [] };
}

export async function reconcileFixedAssets(): Promise<{ cost: Reconciliation; depreciation: Reconciliation; unregistered: Awaited<ReturnType<typeof unregisteredInvoiceLines>> }> {
  const [codes, totals, unregistered] = await Promise.all([categoryAccountCodes(), registerTotals(), unregisteredInvoiceLines()]);
  const glCost = (await Promise.all(codes.cost.map((c) => glBalance(c, 1)))).reduce((a, b) => a + b, 0);
  const glAccumulated = (await Promise.all(codes.accumulated.map((c) => glBalance(c, -1)))).reduce((a, b) => a + b, 0);
  const unregisteredSen = unregistered.reduce((a, l) => a + l.amountSen, 0);
  const costItems: ReconItem[] = unregistered.length
    ? [{ label: "Bought on supplier invoices, not yet in the register", amountSen: unregisteredSen, detail: `${unregistered.length} invoice line${unregistered.length === 1 ? "" : "s"}` }]
    : [];
  const costDiff = glCost - totals.costSen - unregisteredSen;
  const accDiff = glAccumulated - totals.accumulatedSen;
  return {
    cost: {
      key: "asset_cost",
      code: codes.cost.join(", ") || "1500",
      name: "Fixed assets at cost",
      glSen: glCost,
      subledgerLabel: "Cost of assets in the register",
      subledgerSen: totals.costSen,
      items: costItems,
      differenceSen: costDiff,
      toleranceSen: 0,
      status: statusOf(costDiff),
    },
    depreciation: {
      key: "asset_depreciation",
      code: codes.accumulated.join(", ") || "1510",
      name: "Accumulated depreciation",
      glSen: glAccumulated,
      subledgerLabel: "Depreciation in the register",
      subledgerSen: totals.accumulatedSen,
      items: [],
      differenceSen: accDiff,
      toleranceSen: 0,
      status: statusOf(accDiff),
    },
    unregistered,
  };
}

export async function reconcileAll() {
  const [receivables, payables, inventory, assets] = await Promise.all([reconcileReceivables(), reconcilePayables(), reconcileInventory(), reconcileFixedAssets()]);
  const all = [receivables, payables, inventory, assets.cost, assets.depreciation];
  return { receivables, payables, inventory, assetCost: assets.cost, assetDepreciation: assets.depreciation, allClear: all.every((r) => r.status !== "difference") };
}
