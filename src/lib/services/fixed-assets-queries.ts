import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema } from "@/lib/db";
import { fromSen, toSen } from "@/lib/money";
import { accumulatedSen, addMonths, finalPeriod, firstOfMonth, nextRunPeriod, scheduledAccumulated } from "./fixed-assets";
import { invoiceLineMyr } from "./purchasing";

export async function assetCategoryOptions(includeInactive = false) {
  const rows = await db().execute<{ id: string; name: string; life: number; cost: string; accumulated: string; expense: string; is_active: boolean; assets: number }>(sql`
    SELECT c.id, c.name, c.default_life_months AS life, c.is_active, ca.code AS cost, aa.code AS accumulated, ea.code AS expense,
           (SELECT count(*)::int FROM fixed_assets f WHERE f.category_id = c.id AND f.status = 'active') AS assets
    FROM asset_categories c
    JOIN accounts ca ON ca.id = c.cost_account_id
    JOIN accounts aa ON aa.id = c.accumulated_account_id
    JOIN accounts ea ON ea.id = c.expense_account_id
    ${includeInactive ? sql`` : sql`WHERE c.is_active`}
    ORDER BY c.name`);
  return rows.rows;
}

export type AssetListRow = {
  id: string;
  assetNo: string;
  name: string;
  category: string;
  acquisitionDate: string;
  cost: string;
  accumulated: string;
  nbv: string;
  status: "active" | "disposed" | "cancelled";
  fullyDepreciated: boolean;
  funding: string;
  disposalDate: string | null;
};

export async function listAssets(filter: { status?: string; categoryId?: string } = {}): Promise<AssetListRow[]> {
  const where = [];
  if (filter.status && filter.status !== "all") where.push(eq(schema.fixedAssets.status, filter.status as "active"));
  if (filter.categoryId) where.push(eq(schema.fixedAssets.categoryId, filter.categoryId));
  const rows = await db()
    .select({ a: schema.fixedAssets, category: schema.assetCategories.name })
    .from(schema.fixedAssets)
    .innerJoin(schema.assetCategories, eq(schema.assetCategories.id, schema.fixedAssets.categoryId))
    .where(where.length ? and(...where) : undefined)
    .orderBy(desc(schema.fixedAssets.acquisitionDate), desc(schema.fixedAssets.assetNo));
  const acc = await accumulatedSen(db(), rows.map((r) => r.a));
  return rows.map(({ a, category }) => {
    const accumulated = acc.get(a.id) ?? 0;
    const live = a.status === "active";
    return {
      id: a.id,
      assetNo: a.assetNo,
      name: a.name,
      category,
      acquisitionDate: a.acquisitionDate,
      cost: a.cost,
      accumulated: fromSen(live ? accumulated : 0),
      nbv: fromSen(live ? toSen(a.cost) - accumulated : 0),
      status: a.status,
      fullyDepreciated: live && accumulated >= toSen(a.cost) - toSen(a.residualValue),
      funding: a.funding,
      disposalDate: a.disposalDate,
    };
  });
}

export async function assetDetail(id: string) {
  const [row] = await db()
    .select({
      a: schema.fixedAssets,
      category: schema.assetCategories.name,
      supplier: schema.suppliers.name,
      bank: schema.bankAccounts.name,
    })
    .from(schema.fixedAssets)
    .innerJoin(schema.assetCategories, eq(schema.assetCategories.id, schema.fixedAssets.categoryId))
    .leftJoin(schema.suppliers, eq(schema.suppliers.id, schema.fixedAssets.supplierId))
    .leftJoin(schema.bankAccounts, eq(schema.bankAccounts.id, schema.fixedAssets.bankAccountId))
    .where(eq(schema.fixedAssets.id, id))
    .limit(1);
  if (!row) return null;
  const a = row.a;
  const charges = await db()
    .select({ throughPeriod: schema.depreciationLines.throughPeriod, amount: schema.depreciationLines.amount, runId: schema.depreciationLines.runId, createdAt: schema.depreciationLines.createdAt })
    .from(schema.depreciationLines)
    .where(and(eq(schema.depreciationLines.assetId, id), eq(schema.depreciationLines.isActive, true)))
    .orderBy(schema.depreciationLines.throughPeriod);
  const entries = await db().execute<{ id: string; entry_no: string; entry_date: string; description: string; source_event: string; amount: string }>(sql`
    SELECT e.id, e.entry_no, e.entry_date::text, e.description, e.source_event, SUM(l.debit)::text AS amount
    FROM journal_entries e JOIN journal_lines l ON l.journal_entry_id = e.id
    WHERE (e.source_type = 'fixed_asset' AND e.source_id = ${id})
       OR (e.source_type = 'supplier_invoice' AND e.source_id = (SELECT supplier_invoice_id::text FROM supplier_invoice_lines WHERE id = ${a.supplierInvoiceLineId}))
    GROUP BY e.id ORDER BY e.entry_date, e.entry_no`);
  let invoice: { id: string; internalNo: string; supplierInvoiceNo: string } | null = null;
  if (a.supplierInvoiceLineId) {
    const [inv] = await db()
      .select({ id: schema.supplierInvoices.id, internalNo: schema.supplierInvoices.internalNo, supplierInvoiceNo: schema.supplierInvoices.supplierInvoiceNo })
      .from(schema.supplierInvoiceLines)
      .innerJoin(schema.supplierInvoices, eq(schema.supplierInvoices.id, schema.supplierInvoiceLines.supplierInvoiceId))
      .where(eq(schema.supplierInvoiceLines.id, a.supplierInvoiceLineId))
      .limit(1);
    invoice = inv ?? null;
  }
  const accumulated = (await accumulatedSen(db(), [a])).get(a.id) ?? 0;
  // The schedule: month by month from the start (or from the month after opening depreciation) to the end of life.
  const schedule: { period: string; charge: string; accumulated: string; nbv: string; charged: boolean }[] = [];
  const chargedThrough = charges.length ? charges[charges.length - 1].throughPeriod : a.openingThrough;
  const end = a.status === "disposed" && a.disposalDate ? firstOfMonth(a.disposalDate) : finalPeriod(a);
  let p = a.openingThrough ? addMonths(a.openingThrough, 1) : a.depreciationStart;
  for (let guard = 0; p <= end && guard < 700; guard++, p = addMonths(p, 1)) {
    const accP = scheduledAccumulated(a, p);
    const charge = accP - scheduledAccumulated(a, addMonths(p, -1));
    schedule.push({ period: p, charge: fromSen(charge), accumulated: fromSen(accP), nbv: fromSen(toSen(a.cost) - accP), charged: !!chargedThrough && p <= chargedThrough });
  }
  return {
    ...a,
    category: row.category,
    supplier: row.supplier,
    bank: row.bank,
    invoice,
    accumulated: fromSen(accumulated),
    nbv: fromSen(toSen(a.cost) - accumulated),
    charges,
    entries: entries.rows,
    schedule,
  };
}

export async function depreciationRuns(limit = 24) {
  const rows = await db().execute<{ id: string; period: string; status: string; total: string; assets: number; entry_no: string | null; created_at: string; created_by: string | null }>(sql`
    SELECT r.id, r.period::text, r.status, r.total, r.created_at::text,
           (SELECT count(*)::int FROM depreciation_lines d WHERE d.run_id = r.id) AS assets,
           (SELECT e.entry_no FROM journal_entries e WHERE e.source_type = 'depreciation' AND e.source_id = r.id::text AND e.source_event = 'main') AS entry_no,
           u.name AS created_by
    FROM depreciation_runs r LEFT JOIN users u ON u.id = r.created_by
    ORDER BY r.period DESC, r.created_at DESC LIMIT ${limit}`);
  return { runs: rows.rows, next: await nextRunPeriod() };
}

export type UnregisteredLine = {
  lineId: string;
  invoiceId: string;
  internalNo: string;
  supplierInvoiceNo: string;
  supplier: string;
  supplierId: string;
  invoiceDate: string;
  description: string;
  accountCode: string;
  amountSen: number;
};

/**
 * Lines of posted supplier invoices that went to a fixed-asset cost account but are not in the register yet,
 * with the ringgit each posted (the figure the asset's cost must take).
 */
export async function unregisteredInvoiceLines(): Promise<UnregisteredLine[]> {
  const rows = await db().execute<{
    line_id: string;
    invoice_id: string;
    internal_no: string;
    supplier_invoice_no: string;
    supplier: string;
    supplier_id: string;
    invoice_date: string;
    description: string;
    code: string;
  }>(sql`
    SELECT l.id AS line_id, i.id AS invoice_id, i.internal_no, i.supplier_invoice_no, s.name AS supplier, s.id AS supplier_id,
           i.invoice_date::text, l.description, a.code
    FROM supplier_invoice_lines l
    JOIN supplier_invoices i ON i.id = l.supplier_invoice_id
    JOIN suppliers s ON s.id = i.supplier_id
    JOIN accounts a ON a.id = l.account_id
    WHERE i.status NOT IN ('draft', 'void')
      AND l.account_id IN (SELECT cost_account_id FROM asset_categories)
      AND NOT EXISTS (SELECT 1 FROM fixed_assets f WHERE f.supplier_invoice_line_id = l.id AND f.status <> 'cancelled')
    ORDER BY i.invoice_date, i.internal_no`);
  if (!rows.rows.length) return [];
  const invoiceIds = [...new Set(rows.rows.map((r) => r.invoice_id))];
  const invoices = await db().select().from(schema.supplierInvoices).where(inArray(schema.supplierInvoices.id, invoiceIds));
  const lines = await db()
    .select({ id: schema.supplierInvoiceLines.id, invoiceId: schema.supplierInvoiceLines.supplierInvoiceId, amount: schema.supplierInvoiceLines.amount })
    .from(schema.supplierInvoiceLines)
    .where(inArray(schema.supplierInvoiceLines.supplierInvoiceId, invoiceIds))
    .orderBy(schema.supplierInvoiceLines.id);
  const myrByLine = new Map<string, number>();
  for (const inv of invoices) {
    const ls = lines.filter((l) => l.invoiceId === inv.id);
    invoiceLineMyr(inv, ls).forEach((sen, i) => myrByLine.set(ls[i].id, sen));
  }
  return rows.rows.map((r) => ({
    lineId: r.line_id,
    invoiceId: r.invoice_id,
    internalNo: r.internal_no,
    supplierInvoiceNo: r.supplier_invoice_no,
    supplier: r.supplier,
    supplierId: r.supplier_id,
    invoiceDate: r.invoice_date,
    description: r.description,
    accountCode: r.code,
    amountSen: myrByLine.get(r.line_id) ?? 0,
  }));
}

/** Register totals for the reconciliation: cost and accumulated depreciation of assets still held. */
export async function registerTotals() {
  const r = await db().execute<{ cost: string | null; accumulated: string | null }>(sql`
    SELECT SUM(f.cost) AS cost,
           SUM(f.opening_accumulated) + COALESCE((SELECT SUM(d.amount) FROM depreciation_lines d JOIN fixed_assets g ON g.id = d.asset_id
                                                  WHERE d.is_active AND g.status = 'active'), 0) AS accumulated
    FROM fixed_assets f WHERE f.status = 'active'`);
  return { costSen: toSen(r.rows[0]?.cost ?? 0), accumulatedSen: toSen(r.rows[0]?.accumulated ?? 0) };
}
