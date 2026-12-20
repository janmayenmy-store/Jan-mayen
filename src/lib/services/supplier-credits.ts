/**
 * Goods returned to suppliers, and the credit notes suppliers issue.
 *
 * Ledger postings
 *   Purchase return:   Dr 2100 Goods received not invoiced (the supplier's price for the units, from the receipt)
 *                      Cr 1200 Inventory (the units at average cost, as every stock outflow is valued)
 *                      Dr / Cr 5020 Purchase return cost variance for the difference (landed charges, averaging)
 *   Credit note:       Dr 2000 Accounts payable  /  Cr each line's account (2100 for returned stock, the expense
 *                      account for a price reduction on a service)
 *   Used on invoices:  no entry: the payable is already reduced; the invoice and the credit note both close
 *   Refund received:   Dr the bank account  /  Cr 2000 Accounts payable
 *
 * A return from a Shopify location follows the goods-receipt rule: in push mode the units are pushed to Shopify;
 * in mirror mode the return is posted "cost only" and the units leave when Shopify's quantity is reduced, which
 * the sync then records against the return instead of as a stock loss.
 */
import { and, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type Tx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { DomainError } from "@/lib/errors";
import { localDate } from "@/lib/dates";
import { fromSen, toSen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { getSettings } from "@/lib/settings";
import { audit } from "@/lib/audit";
import { consumeLayers, currentUnitCost, expectShopifyChange, recordMovement } from "./inventory";
import { pushPending } from "./inventory-ops";
import { fixedAssetCodes, postEntry, reverseEntry } from "./ledger";
import { documentRate, invoiceLineMyr } from "./purchasing";

export class SupplierCreditError extends DomainError {}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

/* ───────────────────────────── Purchase returns ───────────────────────────── */

export type PurchaseReturnInput = {
  goodsReceiptId: string;
  warehouseId?: string | null;
  returnDate: string;
  reason: string;
  note?: string | null;
  lines: { goodsReceiptLineId: string; quantity: number }[];
};

/** Units of each receipt line already sent back on posted returns (and, with drafts, on draft returns too). */
async function returnedByLine(tx: Tx, goodsReceiptId: string, opts: { includeDrafts: boolean; excludeReturnId?: string }) {
  const res = await tx.execute<{ line_id: string; qty: number }>(sql`
    SELECT l.goods_receipt_line_id AS line_id, SUM(l.quantity)::int AS qty
    FROM purchase_return_lines l JOIN purchase_returns r ON r.id = l.purchase_return_id
    WHERE r.goods_receipt_id = ${goodsReceiptId}
      AND r.status IN ('posted' ${opts.includeDrafts ? sql`, 'draft'` : sql``})
      ${opts.excludeReturnId ? sql`AND r.id <> ${opts.excludeReturnId}` : sql``}
    GROUP BY 1`);
  return new Map(res.rows.map((r) => [r.line_id, Number(r.qty)]));
}

export async function createPurchaseReturn(userId: string, input: PurchaseReturnInput) {
  const lines = input.lines.filter((l) => l.quantity !== 0);
  if (!lines.length) throw new SupplierCreditError("Enter the quantity returned for at least one line");
  if (lines.some((l) => !Number.isInteger(l.quantity) || l.quantity < 0)) throw new SupplierCreditError("Quantities must be positive whole numbers");
  if (!input.reason?.trim()) throw new SupplierCreditError("Give the reason for the return");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.returnDate ?? "")) throw new SupplierCreditError("Enter the return date");
  return db().transaction(async (tx) => {
    const [grn] = await tx.select().from(schema.goodsReceipts).where(eq(schema.goodsReceipts.id, input.goodsReceiptId)).limit(1);
    if (!grn) throw new SupplierCreditError("Goods receipt not found");
    if (grn.status !== "posted") throw new SupplierCreditError("Only stock from a posted goods receipt can be returned");
    if (input.returnDate < grn.receivedDate) throw new SupplierCreditError("The return date cannot be before the goods were received");
    const [po] = await tx.select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, grn.purchaseOrderId)).limit(1);
    const grnLines = await tx.select().from(schema.goodsReceiptLines).where(eq(schema.goodsReceiptLines.goodsReceiptId, grn.id));
    const byId = new Map(grnLines.map((l) => [l.id, l]));
    const returned = await returnedByLine(tx, grn.id, { includeDrafts: true });
    for (const l of lines) {
      const gl = byId.get(l.goodsReceiptLineId);
      if (!gl) throw new SupplierCreditError("A line does not belong to this goods receipt");
      const left = gl.quantity - (returned.get(gl.id) ?? 0);
      if (l.quantity > left) throw new SupplierCreditError(`Only ${left} of the ${gl.quantity} units received on that line are left to return (including draft returns)`);
    }
    const returnNo = await nextNumber(tx, "PRN");
    const [ret] = await tx
      .insert(schema.purchaseReturns)
      .values({
        returnNo,
        supplierId: po.supplierId,
        goodsReceiptId: grn.id,
        warehouseId: input.warehouseId || grn.warehouseId,
        returnDate: input.returnDate,
        reason: input.reason.trim(),
        note: input.note?.trim() || null,
        createdBy: userId,
      })
      .returning();
    await tx.insert(schema.purchaseReturnLines).values(
      lines.map((l) => {
        const gl = byId.get(l.goodsReceiptLineId)!;
        return { purchaseReturnId: ret.id, goodsReceiptLineId: gl.id, variantId: gl.variantId, quantity: l.quantity, unitCostMyr: gl.unitCostMyr };
      }),
    );
    await audit({ userId, action: "purchasing.return.create", entityType: "purchase_return", entityId: ret.id, summary: `${returnNo} from ${grn.grnNo}: ${input.reason.trim()}` }, tx);
    return ret;
  });
}

export async function postPurchaseReturn(id: string, userId: string, opts: { costOnly?: boolean } = {}) {
  const toPush: number[] = [];
  const res = await db().transaction(async (tx) => {
    const [ret] = await tx.select().from(schema.purchaseReturns).where(eq(schema.purchaseReturns.id, id)).for("update").limit(1);
    if (!ret) throw new SupplierCreditError("Purchase return not found");
    if (ret.status !== "draft") throw new SupplierCreditError("This return is already posted or cancelled");
    const [grn] = await tx.select().from(schema.goodsReceipts).where(eq(schema.goodsReceipts.id, ret.goodsReceiptId)).limit(1);
    const [po] = await tx.select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, grn.purchaseOrderId)).for("update").limit(1);
    const [wh] = await tx.select().from(schema.warehouses).where(eq(schema.warehouses.id, ret.warehouseId)).limit(1);
    if (!wh?.isActive) throw new SupplierCreditError("The warehouse the stock is returned from is missing or inactive");
    let push = false;
    let costOnly = false;
    if (wh.type === "shopify_location") {
      const { shopifyStockMode } = await getSettings("inventory", tx);
      if (shopifyStockMode === "push") push = true;
      else if (opts.costOnly) costOnly = true;
      else
        throw new SupplierCreditError(
          `${wh.name} mirrors Shopify. Post this return as "cost only" (then remove the units in Shopify), return from an ERP warehouse, or switch Settings → Inventory to push mode.`,
        );
    }
    const lines = await tx
      .select({ l: schema.purchaseReturnLines, grnLine: schema.goodsReceiptLines })
      .from(schema.purchaseReturnLines)
      .innerJoin(schema.goodsReceiptLines, eq(schema.goodsReceiptLines.id, schema.purchaseReturnLines.goodsReceiptLineId))
      .where(eq(schema.purchaseReturnLines.purchaseReturnId, id));
    const returned = await returnedByLine(tx, grn.id, { includeDrafts: false, excludeReturnId: id });
    let inventorySen = 0;
    let grniSen = 0;
    const when = new Date(`${ret.returnDate}T12:00:00+08:00`);
    for (const { l, grnLine } of lines) {
      const left = grnLine.quantity - (returned.get(grnLine.id) ?? 0);
      if (l.quantity > left) throw new SupplierCreditError(`Only ${left} units of a line on ${grn.grnNo} are left to return`);
      returned.set(grnLine.id, (returned.get(grnLine.id) ?? 0) + l.quantity);
      // Every outflow leaves inventory at average cost, which keeps the valuation equal to the ledger.
      const { cost } = await currentUnitCost(tx, l.variantId);
      const unitAvg = cost ?? round4(Number(grnLine.unitCostMyr) + Number(grnLine.landedCostPerUnit));
      inventorySen += Math.round(unitAvg * 100 * l.quantity);
      grniSen += Math.round(Number(l.unitCostMyr) * 100 * l.quantity);
      await tx.update(schema.purchaseReturnLines).set({ unitAvgCost: unitAvg.toFixed(4) }).where(eq(schema.purchaseReturnLines.id, l.id));
      if (costOnly) {
        await expectShopifyChange(tx, { variantId: l.variantId, warehouseId: ret.warehouseId, quantity: -l.quantity, unitCost: unitAvg, sourceType: "purchase_return", sourceId: ret.id, referenceNo: ret.returnNo });
      } else {
        const mv = await recordMovement(tx, {
          variantId: l.variantId,
          warehouseId: ret.warehouseId,
          type: "purchase_return",
          quantity: -l.quantity,
          unitCost: unitAvg,
          date: when,
          referenceType: "purchase_return",
          referenceId: ret.id,
          referenceNo: ret.returnNo,
          note: `Returned to supplier (${grn.grnNo}): ${ret.reason}`,
          userId,
          pushPending: push,
          idempotencyKey: `prn:${l.id}`,
        });
        await consumeLayers(tx, l.variantId, l.quantity);
        if (mv && push) toPush.push(mv.id);
      }
      // The purchase order counts what was kept, so a replacement can be received against it.
      await tx
        .update(schema.purchaseOrderLines)
        .set({ quantityReceived: sql`GREATEST(${schema.purchaseOrderLines.quantityReceived} - ${l.quantity}, 0)` })
        .where(eq(schema.purchaseOrderLines.id, grnLine.purchaseOrderLineId));
    }
    if (po.status === "received") await tx.update(schema.purchaseOrders).set({ status: "partially_received", updatedAt: new Date() }).where(eq(schema.purchaseOrders.id, po.id));
    const varianceSen = inventorySen - grniSen;
    if (inventorySen > 0 || grniSen > 0) {
      await postEntry(tx, {
        date: ret.returnDate,
        description: `Goods returned to supplier ${ret.returnNo} (${grn.grnNo}, ${po.poNo})${costOnly ? " — cost only, units removed in Shopify" : ""}`,
        sourceType: "purchase_return",
        sourceId: ret.id,
        lines: [
          { account: ACC.grni, debit: grniSen, supplierId: ret.supplierId, description: "Supplier's price for the units returned" },
          ...(varianceSen > 0 ? [{ account: ACC.returnVariance, debit: varianceSen, description: "Average cost above the supplier's price" }] : []),
          { account: ACC.inventory, credit: inventorySen, description: "Units returned at average cost" },
          ...(varianceSen < 0 ? [{ account: ACC.returnVariance, credit: -varianceSen, description: "Average cost below the supplier's price" }] : []),
        ],
        userId,
      });
    }
    await tx.update(schema.purchaseReturns).set({ status: "posted", costOnly, postedBy: userId, postedAt: new Date() }).where(eq(schema.purchaseReturns.id, id));
    await audit(
      { userId, action: "purchasing.return.post", entityType: "purchase_return", entityId: id, summary: `${ret.returnNo}: stock RM ${fromSen(inventorySen)}, supplier price RM ${fromSen(grniSen)}${costOnly ? " (cost only)" : ""}` },
      tx,
    );
    return { returnNo: ret.returnNo, inventory: fromSen(inventorySen), supplierPrice: fromSen(grniSen), variance: fromSen(varianceSen), costOnly };
  });
  if (toPush.length) await pushPending(toPush);
  return res;
}

export async function cancelPurchaseReturn(id: string, userId: string) {
  return db().transaction(async (tx) => {
    const [ret] = await tx.select().from(schema.purchaseReturns).where(eq(schema.purchaseReturns.id, id)).for("update").limit(1);
    if (!ret) throw new SupplierCreditError("Purchase return not found");
    if (ret.status !== "draft") throw new SupplierCreditError("A posted return cannot be cancelled; receive the stock back on the purchase order instead");
    await tx.update(schema.purchaseReturns).set({ status: "cancelled" }).where(eq(schema.purchaseReturns.id, id));
    await audit({ userId, action: "purchasing.return.cancel", entityType: "purchase_return", entityId: id, summary: ret.returnNo }, tx);
  });
}

/** Suggested credit-note lines for a posted return: the supplier's price for each line, against 2100. */
export async function creditNoteFromReturn(purchaseReturnId: string) {
  const [ret] = await db().select().from(schema.purchaseReturns).where(eq(schema.purchaseReturns.id, purchaseReturnId)).limit(1);
  if (!ret) return null;
  const [grn] = await db().select().from(schema.goodsReceipts).where(eq(schema.goodsReceipts.id, ret.goodsReceiptId)).limit(1);
  const [po] = await db().select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, grn.purchaseOrderId)).limit(1);
  const rows = await db()
    .select({ l: schema.purchaseReturnLines, product: schema.products.title, variant: schema.variants.title, poLine: schema.purchaseOrderLines })
    .from(schema.purchaseReturnLines)
    .innerJoin(schema.goodsReceiptLines, eq(schema.goodsReceiptLines.id, schema.purchaseReturnLines.goodsReceiptLineId))
    .innerJoin(schema.purchaseOrderLines, eq(schema.purchaseOrderLines.id, schema.goodsReceiptLines.purchaseOrderLineId))
    .innerJoin(schema.variants, eq(schema.variants.id, schema.purchaseReturnLines.variantId))
    .innerJoin(schema.products, eq(schema.products.id, schema.variants.productId))
    .where(eq(schema.purchaseReturnLines.purchaseReturnId, purchaseReturnId));
  return {
    supplierId: ret.supplierId,
    currency: po.currency,
    exchangeRate: Number(po.exchangeRate),
    lines: rows.map((r) => ({ description: `Returned: ${r.product} — ${r.variant}`, accountCode: ACC.grni, quantity: r.l.quantity, unitPrice: Number(r.poLine.unitCost), taxAmount: 0 })),
  };
}

/* ───────────────────────────── Credit notes ───────────────────────────── */

export type SupplierCreditNoteInput = {
  supplierId: string;
  supplierCreditNoteNo: string;
  supplierInvoiceId?: string | null;
  purchaseReturnId?: string | null;
  creditDate: string;
  currency?: string | null;
  exchangeRate?: number | null;
  note?: string | null;
  lines: { description: string; accountCode: string; quantity: number; unitPrice: number; taxAmount?: number | null; taxCode?: string | null }[];
};

/** Accounts a credit note line may not credit, and why. */
const CREDIT_BLOCKED_ACCOUNTS = new Map<string, string>([
  [ACC.receivable, "is the customer receivables control account"],
  [ACC.inventory, "is changed only by stock documents; return the goods with a purchase return, then credit 2100"],
  [ACC.payable, "is the payable itself and is debited automatically"],
]);

export async function createSupplierCreditNote(userId: string, input: SupplierCreditNoteInput) {
  if (!input.lines.length) throw new SupplierCreditError("Add at least one line");
  if (!input.supplierCreditNoteNo?.trim()) throw new SupplierCreditError("Enter the supplier's credit note number");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.creditDate ?? "")) throw new SupplierCreditError("Enter the credit note date");
  for (const l of input.lines) {
    const why = CREDIT_BLOCKED_ACCOUNTS.get(l.accountCode);
    if (why) throw new SupplierCreditError(`Account ${l.accountCode} ${why}`);
  }
  return db().transaction(async (tx) => {
    const [supplier] = await tx.select().from(schema.suppliers).where(eq(schema.suppliers.id, input.supplierId)).limit(1);
    if (!supplier) throw new SupplierCreditError("Supplier not found");
    let currency = input.currency || supplier.currency;
    let rate = input.exchangeRate ?? null;
    if (input.supplierInvoiceId) {
      const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, input.supplierInvoiceId)).limit(1);
      if (!inv || inv.supplierId !== input.supplierId) throw new SupplierCreditError("The invoice credited does not belong to this supplier");
      if (inv.status === "draft" || inv.status === "void") throw new SupplierCreditError(`Invoice ${inv.supplierInvoiceNo} is ${inv.status}; only a posted invoice can be credited`);
      if (input.currency && input.currency !== inv.currency) throw new SupplierCreditError(`Invoice ${inv.supplierInvoiceNo} is in ${inv.currency}; its credit note must be too`);
      currency = inv.currency;
      // Crediting at the invoice's rate takes the same ringgit off as the invoice put on.
      rate ??= Number(inv.exchangeRate);
    }
    if (input.purchaseReturnId) {
      const [ret] = await tx.select().from(schema.purchaseReturns).where(eq(schema.purchaseReturns.id, input.purchaseReturnId)).limit(1);
      if (!ret || ret.supplierId !== input.supplierId) throw new SupplierCreditError("The return does not belong to this supplier");
      if (ret.status !== "posted") throw new SupplierCreditError(`Return ${ret.returnNo} is not posted`);
      const [other] = await tx
        .select({ creditNo: schema.supplierCreditNotes.creditNo })
        .from(schema.supplierCreditNotes)
        .where(and(eq(schema.supplierCreditNotes.purchaseReturnId, ret.id), sql`${schema.supplierCreditNotes.status} <> 'void'`))
        .limit(1);
      if (other) throw new SupplierCreditError(`Return ${ret.returnNo} already has credit note ${other.creditNo}`);
    }
    rate = documentRate(currency, rate, SupplierCreditError);
    const [dup] = await tx
      .select({ creditNo: schema.supplierCreditNotes.creditNo })
      .from(schema.supplierCreditNotes)
      .where(and(eq(schema.supplierCreditNotes.supplierId, input.supplierId), eq(schema.supplierCreditNotes.supplierCreditNoteNo, input.supplierCreditNoteNo.trim())))
      .limit(1);
    if (dup) throw new SupplierCreditError(`Credit note ${input.supplierCreditNoteNo.trim()} from ${supplier.name} is already recorded as ${dup.creditNo}`);

    const codes = [...new Set(input.lines.map((l) => l.accountCode))];
    const accountRows = await tx.select({ id: schema.accounts.id, code: schema.accounts.code, type: schema.accounts.type }).from(schema.accounts).where(inArray(schema.accounts.code, codes));
    const accountByCode = new Map(accountRows.map((a) => [a.code, a]));
    const fixed = await fixedAssetCodes(tx, codes);
    if (fixed.length) throw new SupplierCreditError(`Account ${fixed[0]} is a fixed-asset account; record a refund on an asset as its disposal under Accounting → Fixed assets`);
    let subtotalSen = 0;
    let taxSen = 0;
    const lineValues = input.lines.map((l) => {
      const acc = accountByCode.get(l.accountCode);
      if (!acc) throw new SupplierCreditError(`Account ${l.accountCode} does not exist`);
      if (acc.type === "equity") throw new SupplierCreditError(`Account ${l.accountCode} cannot be used on a credit note`);
      if (!l.description?.trim()) throw new SupplierCreditError("Each line needs a description");
      if (!(l.quantity > 0) || !(l.unitPrice >= 0)) throw new SupplierCreditError("Quantity must be positive and price cannot be negative");
      const amountSen = Math.round(l.quantity * l.unitPrice * 100);
      const lineTaxSen = toSen(l.taxAmount ?? 0);
      if (lineTaxSen < 0) throw new SupplierCreditError("Tax cannot be negative");
      subtotalSen += amountSen;
      taxSen += lineTaxSen;
      return { accountId: acc.id, description: l.description.trim(), quantity: String(l.quantity), unitPrice: l.unitPrice.toFixed(4), amount: fromSen(amountSen), taxCode: l.taxCode ?? null };
    });
    const totalSen = subtotalSen + taxSen;
    if (totalSen <= 0) throw new SupplierCreditError("The credit note total must be more than zero");
    const creditNo = await nextNumber(tx, "SCN");
    const [cn] = await tx
      .insert(schema.supplierCreditNotes)
      .values({
        creditNo,
        supplierCreditNoteNo: input.supplierCreditNoteNo.trim(),
        supplierId: input.supplierId,
        supplierInvoiceId: input.supplierInvoiceId || null,
        purchaseReturnId: input.purchaseReturnId || null,
        creditDate: input.creditDate,
        currency,
        exchangeRate: String(rate),
        subtotal: fromSen(subtotalSen),
        taxAmount: fromSen(taxSen),
        total: fromSen(totalSen),
        totalMyr: fromSen(Math.round(totalSen * rate)),
        note: input.note?.trim() || null,
        createdBy: userId,
      })
      .returning();
    await tx.insert(schema.supplierCreditNoteLines).values(lineValues.map((v) => ({ ...v, creditNoteId: cn.id })));
    await audit({ userId, action: "purchasing.credit_note.create", entityType: "supplier_credit_note", entityId: cn.id, summary: `${creditNo} (${input.supplierCreditNoteNo.trim()}) ${currency} ${fromSen(totalSen)}` }, tx);
    return cn;
  });
}

/**
 * Posts the credit note to payables. When it names an open invoice, as much as the invoice still owes is
 * applied to it straight away.
 */
export async function postSupplierCreditNote(id: string, userId: string) {
  return db().transaction(async (tx) => {
    const [cn] = await tx.select().from(schema.supplierCreditNotes).where(eq(schema.supplierCreditNotes.id, id)).for("update").limit(1);
    if (!cn) throw new SupplierCreditError("Credit note not found");
    if (cn.status !== "draft") throw new SupplierCreditError("This credit note is already posted");
    const lines = await tx
      .select({ l: schema.supplierCreditNoteLines, code: schema.accounts.code })
      .from(schema.supplierCreditNoteLines)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.supplierCreditNoteLines.accountId))
      .where(eq(schema.supplierCreditNoteLines.creditNoteId, id))
      .orderBy(schema.supplierCreditNoteLines.id);
    const totalMyrSen = toSen(cn.totalMyr);
    const myrParts = invoiceLineMyr(cn, lines.map((x) => x.l));
    await postEntry(tx, {
      date: cn.creditDate,
      description: `Supplier credit note ${cn.supplierCreditNoteNo} (${cn.creditNo})`,
      sourceType: "supplier_credit_note",
      sourceId: cn.id,
      lines: [
        { account: ACC.payable, debit: totalMyrSen, supplierId: cn.supplierId },
        ...lines.map((x, i) => ({ account: x.code, credit: myrParts[i], description: x.l.description, supplierId: cn.supplierId, taxCode: x.l.taxCode })),
      ],
      userId,
    });
    await tx.update(schema.supplierCreditNotes).set({ status: "posted", updatedAt: new Date() }).where(eq(schema.supplierCreditNotes.id, id));
    let applied = 0;
    if (cn.supplierInvoiceId) {
      const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, cn.supplierInvoiceId)).for("update").limit(1);
      if (inv && ["posted", "partially_paid"].includes(inv.status)) {
        applied = Math.min(totalMyrSen, toSen(inv.totalMyr) - toSen(inv.amountPaidMyr));
        if (applied > 0) await applyToInvoices(tx, { ...cn, status: "posted" }, [{ invoice: inv, amountSen: applied }], cn.creditDate, userId);
      }
    }
    await audit({ userId, action: "purchasing.credit_note.post", entityType: "supplier_credit_note", entityId: id, summary: `${cn.creditNo} RM ${cn.totalMyr}${applied ? `, RM ${fromSen(applied)} applied to its invoice` : ""}` }, tx);
    return { creditNo: cn.creditNo, appliedMyr: fromSen(applied) };
  });
}

type CreditRow = typeof schema.supplierCreditNotes.$inferSelect;
type InvoiceRow = typeof schema.supplierInvoices.$inferSelect;

async function applyToInvoices(tx: Tx, cn: CreditRow, uses: { invoice: InvoiceRow; amountSen: number }[], date: string, userId: string) {
  let total = 0;
  for (const u of uses) {
    await tx.insert(schema.supplierCreditApplications).values({ creditNoteId: cn.id, kind: "invoice", supplierInvoiceId: u.invoice.id, appliedDate: date, amountMyr: fromSen(u.amountSen), createdBy: userId });
    const [inv] = await tx
      .update(schema.supplierInvoices)
      .set({ amountPaidMyr: sql`${schema.supplierInvoices.amountPaidMyr} + ${fromSen(u.amountSen)}::numeric`, updatedAt: new Date() })
      .where(eq(schema.supplierInvoices.id, u.invoice.id))
      .returning();
    await tx
      .update(schema.supplierInvoices)
      .set({ status: toSen(inv.amountPaidMyr) >= toSen(inv.totalMyr) ? "paid" : "partially_paid" })
      .where(eq(schema.supplierInvoices.id, inv.id));
    total += u.amountSen;
  }
  await settleCredit(tx, cn.id, total);
}

async function settleCredit(tx: Tx, creditNoteId: string, addSen: number) {
  const [cn] = await tx
    .update(schema.supplierCreditNotes)
    .set({ amountAppliedMyr: sql`${schema.supplierCreditNotes.amountAppliedMyr} + ${fromSen(addSen)}::numeric`, updatedAt: new Date() })
    .where(eq(schema.supplierCreditNotes.id, creditNoteId))
    .returning();
  await tx
    .update(schema.supplierCreditNotes)
    .set({ status: toSen(cn.amountAppliedMyr) >= toSen(cn.totalMyr) ? "applied" : "partially_applied" })
    .where(eq(schema.supplierCreditNotes.id, creditNoteId));
}

async function lockOpenCredit(tx: Tx, id: string) {
  const [cn] = await tx.select().from(schema.supplierCreditNotes).where(eq(schema.supplierCreditNotes.id, id)).for("update").limit(1);
  if (!cn) throw new SupplierCreditError("Credit note not found");
  if (!["posted", "partially_applied"].includes(cn.status)) throw new SupplierCreditError(`Credit note ${cn.creditNo} has nothing left to use (${cn.status.replace("_", " ")})`);
  return { cn, freeSen: toSen(cn.totalMyr) - toSen(cn.amountAppliedMyr) };
}

/** Uses the credit against the supplier's open invoices. The payable is already reduced, so no entry is posted. */
export async function applySupplierCredit(userId: string, creditNoteId: string, allocations: { supplierInvoiceId: string; amount: number }[]) {
  const wanted = allocations.filter((a) => toSen(a.amount) > 0);
  if (!wanted.length) throw new SupplierCreditError("Enter an amount against at least one invoice");
  if (new Set(wanted.map((a) => a.supplierInvoiceId)).size !== wanted.length) throw new SupplierCreditError("An invoice appears more than once");
  return db().transaction(async (tx) => {
    const { cn, freeSen } = await lockOpenCredit(tx, creditNoteId);
    const askSen = wanted.reduce((a, x) => a + toSen(x.amount), 0);
    if (askSen > freeSen) throw new SupplierCreditError(`Only RM ${fromSen(freeSen)} of ${cn.creditNo} is left to use`);
    const uses: { invoice: InvoiceRow; amountSen: number }[] = [];
    for (const a of wanted) {
      const [inv] = await tx.select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, a.supplierInvoiceId)).for("update").limit(1);
      if (!inv || inv.supplierId !== cn.supplierId) throw new SupplierCreditError("An invoice does not belong to this supplier");
      if (!["posted", "partially_paid"].includes(inv.status)) throw new SupplierCreditError(`Invoice ${inv.supplierInvoiceNo} is not open`);
      const outstanding = toSen(inv.totalMyr) - toSen(inv.amountPaidMyr);
      if (toSen(a.amount) > outstanding) throw new SupplierCreditError(`RM ${a.amount.toFixed(2)} is more than the RM ${fromSen(outstanding)} outstanding on ${inv.supplierInvoiceNo}`);
      uses.push({ invoice: inv, amountSen: toSen(a.amount) });
    }
    await applyToInvoices(tx, cn, uses, localDate(), userId);
    await audit({ userId, action: "purchasing.credit_note.apply", entityType: "supplier_credit_note", entityId: cn.id, summary: `${cn.creditNo}: RM ${fromSen(askSen)} used on ${uses.map((u) => u.invoice.supplierInvoiceNo).join(", ")}` }, tx);
    return { creditNo: cn.creditNo, applied: fromSen(askSen), remaining: fromSen(freeSen - askSen) };
  });
}

/** Records the supplier paying the credit back: Dr the bank account, Cr 2000. */
export async function refundSupplierCredit(userId: string, creditNoteId: string, input: { date: string; bankAccountId: string; amount: number; reference?: string | null }) {
  const amountSen = toSen(input.amount);
  if (amountSen <= 0) throw new SupplierCreditError("Enter the amount received");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")) throw new SupplierCreditError("Enter the date the refund was received");
  return db().transaction(async (tx) => {
    const { cn, freeSen } = await lockOpenCredit(tx, creditNoteId);
    if (amountSen > freeSen) throw new SupplierCreditError(`Only RM ${fromSen(freeSen)} of ${cn.creditNo} is left to refund`);
    if (input.date < cn.creditDate) throw new SupplierCreditError("The refund cannot be dated before the credit note");
    const [bank] = await tx
      .select({ id: schema.bankAccounts.id, code: schema.accounts.code, name: schema.bankAccounts.name })
      .from(schema.bankAccounts)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
      .where(eq(schema.bankAccounts.id, input.bankAccountId))
      .limit(1);
    if (!bank) throw new SupplierCreditError("Bank account not found");
    const [app] = await tx
      .insert(schema.supplierCreditApplications)
      .values({ creditNoteId: cn.id, kind: "refund", bankAccountId: bank.id, appliedDate: input.date, amountMyr: fromSen(amountSen), reference: input.reference?.trim() || null, createdBy: userId })
      .returning();
    await postEntry(tx, {
      date: input.date,
      description: `Refund received on supplier credit note ${cn.supplierCreditNoteNo} (${cn.creditNo})${input.reference ? `, ${input.reference.trim()}` : ""}`,
      sourceType: "supplier_credit_note",
      sourceId: cn.id,
      sourceEvent: `refund:${app.id}`,
      lines: [
        { account: bank.code, debit: amountSen, supplierId: cn.supplierId },
        { account: ACC.payable, credit: amountSen, supplierId: cn.supplierId },
      ],
      userId,
    });
    await settleCredit(tx, cn.id, amountSen);
    await audit({ userId, action: "purchasing.credit_note.refund", entityType: "supplier_credit_note", entityId: cn.id, summary: `${cn.creditNo}: RM ${fromSen(amountSen)} received into ${bank.name}` }, tx);
    return { creditNo: cn.creditNo, refunded: fromSen(amountSen), remaining: fromSen(freeSen - amountSen) };
  });
}

/** Voids a credit note recorded in error. Refused once any of it has been used or refunded. */
export async function voidSupplierCreditNote(id: string, userId: string, reason: string) {
  if (!reason?.trim()) throw new SupplierCreditError("Give a reason");
  return db().transaction(async (tx) => {
    const [cn] = await tx.select().from(schema.supplierCreditNotes).where(eq(schema.supplierCreditNotes.id, id)).for("update").limit(1);
    if (!cn) throw new SupplierCreditError("Credit note not found");
    if (cn.status === "void") throw new SupplierCreditError("Already void");
    if (toSen(cn.amountAppliedMyr) > 0) throw new SupplierCreditError("This credit note has been used on invoices or refunded, so it cannot be voided");
    if (cn.status !== "draft") {
      const [je] = await tx
        .select({ id: schema.journalEntries.id })
        .from(schema.journalEntries)
        .where(and(eq(schema.journalEntries.sourceType, "supplier_credit_note"), eq(schema.journalEntries.sourceId, cn.id), eq(schema.journalEntries.sourceEvent, "main")))
        .limit(1);
      if (je) await reverseEntry(tx, je.id, localDate(), userId, `Credit note voided: ${reason.trim()}`);
    }
    await tx.update(schema.supplierCreditNotes).set({ status: "void", note: [cn.note, `Void: ${reason.trim()}`].filter(Boolean).join(" · "), updatedAt: new Date() }).where(eq(schema.supplierCreditNotes.id, id));
    await audit({ userId, action: "purchasing.credit_note.void", entityType: "supplier_credit_note", entityId: id, summary: `${cn.creditNo}: ${reason.trim()}` }, tx);
  });
}
