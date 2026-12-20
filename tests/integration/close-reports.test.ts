/**
 * Phase 3c: reports as at a date for the year-end pack — bank reconciliation statement, stock valuation from the
 * movement and cost history, payables ageing agreed to the ledger, the purchase report and the SST export.
 *
 * Everything is dated October/November 2026 and posted later (the test runs after those dates), which is the
 * case the as-at reports exist for: each must read the document dates, not the time the documents were posted.
 *
 *   Stock (ERP warehouse): XS 10 @ 50 received 5 Oct, XS 10 @ 60 + S 4 @ 30 received 20 Oct.
 *     XS carries a Shopify unit cost of 40 from 30 Sep. M arrives 15 Oct with no cost; its cost is set on 1 Nov.
 *   Payables: TEX invoices 500 (6 Oct, due 5 Nov) and 720 (21 Oct, due 20 Nov); 200 paid 30 Oct; credit note 50
 *     (25 Oct) unapplied. Courier invoice 200 (15 Sep, due 15 Oct) paid with 250 on 10 Oct (50 unallocated);
 *     courier invoice 80 (12 Oct, due 11 Nov) voided after the period.
 *   Bank (1010): capital 20,000 (1 Oct); payments above; income 300 (28 Oct) not yet on the statement; a journal
 *     and its reversal (15 Oct), both unpresented. Statement: capital, courier, bank charges 5 (31 Oct), TEX
 *     payment presented 2 Nov.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { bookStatementLine, createManualJournal, importBankStatement, matchStatementLine, reverseJournal, setStatementLineStatus } from "@/lib/services/accounting";
import { bankReconciliationDoc, bankReconciliationStatement } from "@/lib/services/bank-reconciliation";
import { recordMovement, setVariantAvgCost } from "@/lib/services/inventory";
import { payablesAgeing, payablesAgeingDoc, purchaseReport, purchaseReportDoc } from "@/lib/services/payables-reports";
import {
  createGoodsReceipt,
  createPurchaseOrder,
  createSupplierInvoice,
  createSupplierPayment,
  postGoodsReceipt,
  postSupplierInvoice,
  setPurchaseOrderStatus,
  voidSupplierInvoice,
} from "@/lib/services/purchasing";
import { createSupplierCreditNote, postSupplierCreditNote } from "@/lib/services/supplier-credits";
import { sstDoc } from "@/lib/services/sst-docs";
import { stockValuationAt, stockValuationDoc } from "@/lib/services/stock-valuation";
import { resetDatabase } from "../helpers/db";

let userId: string;
let approverId: string;
let tex: string;
let courier: string;
let bankAccountId: string;
let erpWh: string;
let xs: string;
let s: string;
let m: string;
let invA: string;
let invB: string;
let invV: string;
let texPaymentId: string;
let courierPaymentId: string;

/** Inserts a variant whose costs take effect from `costFrom`, as if it had been synced from Shopify then. */
async function variant(productId: string, title: string, size: string, shopifyUnitCost: string | null, costFrom: string) {
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT set_config('jm.cost_effective_at', ${costFrom}, true)`);
    const [v] = await tx.insert(schema.variants).values({ productId, title, size, color: "Sage Green", shopifyUnitCost }).returning({ id: schema.variants.id });
    return v.id;
  });
}

async function receive(supplierId: string, date: string, lines: { variantId: string; qty: number; unitCost: number }[]) {
  const po = await createPurchaseOrder(userId, { supplierId, orderDate: date, lines: lines.map((l) => ({ variantId: l.variantId, quantity: l.qty, unitCost: l.unitCost })) });
  await setPurchaseOrderStatus(po.id, approverId, "approve");
  const pls = await db().select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, po.id));
  const grn = await createGoodsReceipt(userId, {
    purchaseOrderId: po.id,
    warehouseId: erpWh,
    receivedDate: date,
    lines: pls.map((pl) => ({ purchaseOrderLineId: pl.id, quantity: pl.quantity })),
    charges: [],
  });
  await postGoodsReceipt(grn.id, userId);
  return grn;
}

async function invoice(supplierId: string, no: string, invoiceDate: string, dueDate: string, lines: { description: string; accountCode: string; quantity: number; unitPrice: number }[], goodsReceiptId?: string) {
  const inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: no, invoiceDate, dueDate, goodsReceiptId, lines });
  await postSupplierInvoice(inv.id, userId);
  return inv.id;
}

/** The ledger line on the bank account in a journal entry, found by the entry or by its source document. */
async function bankLineOf(by: { entryId: string } | { sourceType: string; sourceId: string }) {
  const [line] = await db()
    .select({ id: schema.journalLines.id })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.journalEntryId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(
      and(
        "entryId" in by ? eq(schema.journalEntries.id, by.entryId) : and(eq(schema.journalEntries.sourceType, by.sourceType), eq(schema.journalEntries.sourceId, by.sourceId)),
        eq(schema.accounts.code, "1010"),
      ),
    );
  return line.id;
}

beforeAll(async () => {
  await resetDatabase();
  const [u] = await db().insert(schema.users).values({ email: "p3c@example.com", name: "P3c", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  [{ id: approverId }] = await db().insert(schema.users).values({ email: "p3c-approver@example.com", name: "Approver", role: "finance_manager", passwordHash: "x" }).returning();
  [{ id: tex }] = await db().insert(schema.suppliers).values({ code: "TEX1", name: "Example Textiles Sdn Bhd", paymentTermsDays: 30 }).returning();
  [{ id: courier }] = await db().insert(schema.suppliers).values({ code: "CUR1", name: "Example Courier Sdn Bhd", paymentTermsDays: 30 }).returning();
  [{ id: bankAccountId }] = await db().select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).limit(1);
  [{ id: erpWh }] = await db().select({ id: schema.warehouses.id }).from(schema.warehouses).where(eq(schema.warehouses.code, "ERP-MAIN"));
  const [p] = await db().insert(schema.products).values({ title: "Nyonya Kebaya Top" }).returning({ id: schema.products.id });
  xs = await variant(p.id, "Sage Green / XS", "XS", "40.00", "2026-09-30T00:00:00+08:00");
  s = await variant(p.id, "Sage Green / S", "S", null, "2026-09-30T00:00:00+08:00");
  m = await variant(p.id, "Sage Green / M", "M", null, "2026-09-30T00:00:00+08:00");

  const capital = await createManualJournal(userId, { date: "2026-10-01", description: "Partners' capital", lines: [{ accountCode: "1010", debit: 20000 }, { accountCode: "3000", credit: 20000 }] });
  const grnA = await receive(tex, "2026-10-05", [{ variantId: xs, qty: 10, unitCost: 50 }]);
  await db().transaction((tx) =>
    recordMovement(tx, { variantId: m, warehouseId: erpWh, type: "opening", quantity: 2, date: new Date("2026-10-15T12:00:00+08:00"), note: "Found on count, no cost known", userId }),
  );
  const grnB = await receive(tex, "2026-10-20", [
    { variantId: xs, qty: 10, unitCost: 60 },
    { variantId: s, qty: 4, unitCost: 30 },
  ]);

  invA = await invoice(tex, "TX-A", "2026-10-06", "2026-11-05", [{ description: "XS", accountCode: "2100", quantity: 10, unitPrice: 50 }], grnA.id);
  invB = await invoice(
    tex,
    "TX-B",
    "2026-10-21",
    "2026-11-20",
    [
      { description: "XS", accountCode: "2100", quantity: 10, unitPrice: 60 },
      { description: "S", accountCode: "2100", quantity: 4, unitPrice: 30 },
    ],
    grnB.id,
  );
  const invC = await invoice(courier, "CR-9", "2026-09-15", "2026-10-15", [{ description: "September deliveries", accountCode: "6100", quantity: 1, unitPrice: 200 }]);
  invV = await invoice(courier, "CR-10", "2026-10-12", "2026-11-11", [{ description: "Keyed in error", accountCode: "6100", quantity: 1, unitPrice: 80 }]);
  const cn = await createSupplierCreditNote(userId, { supplierId: tex, supplierCreditNoteNo: "TX-CN1", creditDate: "2026-10-25", note: "Late delivery rebate", lines: [{ description: "Rebate", accountCode: "6100", quantity: 1, unitPrice: 50 }] });
  await postSupplierCreditNote(cn.id, userId);
  ({ id: courierPaymentId } = await createSupplierPayment(userId, { supplierId: courier, paymentDate: "2026-10-10", bankAccountId, amount: 250, allocations: [{ supplierInvoiceId: invC, amount: 200 }] }));
  ({ id: texPaymentId } = await createSupplierPayment(userId, { supplierId: tex, paymentDate: "2026-10-30", bankAccountId, amount: 200, allocations: [{ supplierInvoiceId: invA, amount: 200 }] }));
  await createManualJournal(userId, { date: "2026-10-28", description: "Consulting income", lines: [{ accountCode: "1010", debit: 300 }, { accountCode: "4900", credit: 300 }] });
  const wrong = await createManualJournal(userId, { date: "2026-10-15", description: "Rent keyed to the wrong account", lines: [{ accountCode: "6600", debit: 99 }, { accountCode: "1010", credit: 99 }] });
  await reverseJournal(wrong!.id, userId, "Wrong account", "2026-10-15");

  await importBankStatement(
    userId,
    bankAccountId,
    [
      "Date,Description,Amount,Balance",
      "01/10/2026,CAPITAL INJECTION,20000.00,20000.00",
      "10/10/2026,IBG EXAMPLE COURIER,-250.00,19750.00",
      "31/10/2026,SERVICE CHARGE,-5.00,19745.00",
      "02/11/2026,IBG EXAMPLE TEXTILES,-200.00,19545.00",
    ].join("\n"),
    { date: "Date", description: "Description", amount: "Amount", balance: "Balance", dateFormat: "DD/MM/YYYY" },
  );
  const lines = await db().select().from(schema.bankStatementLines);
  const byDesc = (d: string) => lines.find((l) => l.description === d)!.id;
  await matchStatementLine(userId, byDesc("CAPITAL INJECTION"), await bankLineOf({ entryId: capital!.id }));
  await matchStatementLine(userId, byDesc("IBG EXAMPLE COURIER"), await bankLineOf({ sourceType: "supplier_payment", sourceId: courierPaymentId }));
  await matchStatementLine(userId, byDesc("IBG EXAMPLE TEXTILES"), await bankLineOf({ sourceType: "supplier_payment", sourceId: texPaymentId }));
});

afterAll(async () => {
  await closeDb();
});

describe("stock valuation as at a date", () => {
  it("records each cost change in the history, dated by the document rather than the posting time", async () => {
    const h = await db().select().from(schema.variantCostHistory).where(eq(schema.variantCostHistory.variantId, xs)).orderBy(schema.variantCostHistory.effectiveAt);
    expect(h.map((r) => [r.effectiveAt.toISOString(), r.avgCost, r.shopifyUnitCost])).toEqual([
      ["2026-09-29T16:00:00.000Z", null, "40.0000"],
      ["2026-10-05T04:00:00.000Z", "50.0000", "40.0000"], // 12:00 on 5 Oct, Malaysia time
      ["2026-10-20T04:00:00.000Z", "55.0000", "40.0000"],
    ]);
  });

  it("values nothing before the first receipt and agrees to the ledger at each date", async () => {
    const sep = await stockValuationAt("2026-09-30");
    expect([sep.lines.length, sep.total, sep.ledgerBalance, sep.difference]).toEqual([0, 0, 0, 0]);

    const oct10 = await stockValuationAt("2026-10-10");
    expect(oct10.lines.map((l) => [l.variant, l.quantity, l.unitCost, l.value, l.costBasis])).toEqual([["Sage Green / XS", 10, 50, 500, "erp_avg_cost"]]);
    expect([oct10.total, oct10.ledgerBalance, oct10.difference]).toEqual([500, 500, 0]);

    const oct31 = await stockValuationAt("2026-10-31");
    expect(oct31.lines.map((l) => [l.variant, l.quantity, l.unitCost, l.value])).toEqual([
      ["Sage Green / M", 2, null, null],
      ["Sage Green / S", 4, 30, 120],
      ["Sage Green / XS", 20, 55, 1100],
    ]);
    expect([oct31.units, oct31.total, oct31.ledgerBalance, oct31.difference]).toEqual([26, 1220, 1220, 0]);
    expect(oct31.unvalued.map((l) => l.variant)).toEqual(["Sage Green / M"]);
  });

  it("a cost set later values those units only from that date, and the setting does not leak to other changes", async () => {
    await db().transaction(async (tx) => {
      await setVariantAvgCost(tx, m, 70, new Date("2026-11-01T04:00:00Z"));
      await tx.update(schema.variants).set({ shopifyUnitCost: "65.00" }).where(eq(schema.variants.id, m));
    });
    const h = await db().select().from(schema.variantCostHistory).where(eq(schema.variantCostHistory.variantId, m)).orderBy(schema.variantCostHistory.id);
    expect(h[1].effectiveAt.toISOString()).toBe("2026-11-01T04:00:00.000Z");
    expect(h[2].effectiveAt.getTime()).toBeGreaterThan(Date.now() - 60_000); // the unit-cost change takes the time it was made
    expect((await stockValuationAt("2026-10-31")).unvalued.length).toBe(1);
    const nov2 = await stockValuationAt("2026-11-02");
    expect(nov2.lines.find((l) => l.variantId === m)).toMatchObject({ quantity: 2, unitCost: 70, value: 140 });
    expect([nov2.total, nov2.ledgerBalance, nov2.difference]).toEqual([1360, 1220, 140]); // M was never costed in the ledger
  });

  it("filters by warehouse without a ledger comparison, and the export carries the totals", async () => {
    const one = await stockValuationAt("2026-10-31", { warehouseId: erpWh });
    expect([one.total, one.ledgerBalance, one.difference]).toEqual([1220, null, null]);
    const doc = await stockValuationDoc("2026-10-31");
    expect(doc.kpis.map((k) => k.value)).toEqual([26, 1220, 1220]);
    expect(doc.sheets[0].rows.at(-1)).toMatchObject({ product: "Total", kind: "total", quantity: 26, value: 1220 });
    expect(doc.notes.join(" ")).toMatch(/1 line\(s\), 2 unit\(s\), have no cost/);
  });
});

describe("payables ageing as at a date", () => {
  it("lists what was owed at the end of October, agreed to the ledger supplier by supplier", async () => {
    const a = await payablesAgeing("2026-10-31");
    expect(a.items.map((i) => [i.supplier, i.kind, i.bucket, i.amount])).toEqual([
      ["Example Courier Sdn Bhd", "invoice", "current", 80],
      ["Example Textiles Sdn Bhd", "invoice", "current", 300],
      ["Example Textiles Sdn Bhd", "invoice", "current", 720],
      ["Example Courier Sdn Bhd", "payment", "unapplied", -50],
      ["Example Textiles Sdn Bhd", "credit_note", "unapplied", -50],
    ]);
    const bySup = Object.fromEntries(a.suppliers.map((r) => [r.supplier, [r.buckets.current, r.buckets.d1_30, r.buckets.unapplied, r.total, r.ledger, r.difference]]));
    expect(bySup).toEqual({
      // 300 left on TX-A, 720 on TX-B, both not yet due; the credit note waits unapplied.
      "Example Textiles Sdn Bhd": [1020, 0, -50, 970, 970, 0],
      // CR-9 paid; 50 of the payment unallocated; CR-10 open because it was voided after the date.
      "Example Courier Sdn Bhd": [80, 0, -50, 30, 30, 0],
    });
    expect([a.totals.total, a.totals.ledger, a.totals.difference]).toEqual([1000, 1000, 0]);
  });

  it("ages the same invoices a month later, and a void counts from the date it is made", async () => {
    await voidSupplierInvoice(invV, userId, "Keyed in error"); // reversed today, after every date below but the last
    const nov = await payablesAgeing("2026-11-30");
    const tx = nov.suppliers.find((r) => r.supplierId === tex)!;
    expect([tx.buckets.current, tx.buckets.d1_30, tx.buckets.unapplied, tx.total]).toEqual([0, 1020, -50, 970]);
    expect(nov.items.filter((i) => i.kind === "invoice").map((i) => [i.id, i.daysOverdue, i.bucket, i.amount])).toEqual([
      [invV, 19, "d1_30", 80],
      [invA, 25, "d1_30", 300],
      [invB, 10, "d1_30", 720],
    ]);
    expect(nov.totals.difference).toBe(0);
    const later = await payablesAgeing("2099-12-31");
    expect(later.items.some((i) => i.id === invV)).toBe(false);
    expect(later.suppliers.find((r) => r.supplierId === courier)!.total).toBe(-50);
    expect(later.totals.difference).toBe(0);
  });

  it("before the first payment, the courier invoice is the whole balance and is not yet due", async () => {
    const a = await payablesAgeing("2026-10-01");
    expect(a.items.map((i) => [i.supplier, i.bucket, i.amount])).toEqual([["Example Courier Sdn Bhd", "current", 200]]);
    expect(a.totals.difference).toBe(0);
    const doc = await payablesAgeingDoc("2026-10-01");
    expect(doc.sheets.map((x) => x.name)).toEqual(expect.arrayContaining(["By supplier", "Open items"]));
  });
});

describe("purchase report", () => {
  it("totals October's invoices and credit notes by supplier and the goods received by product", async () => {
    const r = await purchaseReport({ start: "2026-10-01", end: "2026-10-31" });
    expect(r.suppliers.map((x) => [x.supplier, x.invoices, x.total, x.creditNotes, x.credits, x.net])).toEqual([["Example Textiles Sdn Bhd", 2, 1220, 1, 50, 1170]]);
    expect(r.invoices.map((i) => i.supplierInvoiceNo)).toEqual(["TX-A", "TX-B"]); // CR-10 is void, CR-9 is September's
    expect(r.products.map((p) => [p.size, p.units, p.value, p.receipts])).toEqual([
      ["XS", 20, 1100, 2],
      ["S", 4, 120, 1],
    ]);
    expect([r.totals.total, r.totals.credits, r.totals.net, r.totals.unitsReceived, r.totals.receivedValue]).toEqual([1220, 50, 1170, 24, 1220]);
    const doc = await purchaseReportDoc({ start: "2026-10-01", end: "2026-10-31" });
    expect(doc.kpis.map((k) => k.value)).toEqual([1220, 50, 1170, 24]);
  });
});

describe("bank reconciliation statement", () => {
  it("agrees the statement to the ledger at the end of October through the reconciling items", async () => {
    const r = await bankReconciliationStatement(bankAccountId, "2026-10-31");
    expect([r.statementBalance, r.statementBalanceSource, r.lastStatementLine]).toEqual([19745, "imported", "2026-10-31"]);
    expect(r.deposits.map((d) => [d.date, d.amount])).toEqual([["2026-10-28", 300]]);
    // The TEX payment was presented on 2 November, so it is unpresented at 31 October. The wrong rent journal
    // and its reversal cancel and are left out.
    expect(r.payments.map((p) => [p.date, p.amount])).toEqual([["2026-10-30", -200]]);
    expect(r.onlyOnStatement.map((x) => [x.description, x.amount, x.status])).toEqual([["SERVICE CHARGE", -5, "unmatched"]]);
    expect([r.adjustedBank, r.ledgerBalance, r.adjustedLedger, r.difference]).toEqual([19845, 19850, 19845, 0]);
  });

  it("a month later the payment is presented and the same items remain", async () => {
    const r = await bankReconciliationStatement(bankAccountId, "2026-11-30");
    expect([r.statementBalance, r.depositsInTransit, r.unpresentedPayments, r.notInLedger, r.difference]).toEqual([19545, 300, 0, -5, 0]);
  });

  it("booking the charge clears it, and a balance typed in by hand replaces the imported one", async () => {
    const [charge] = await db().select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.description, "SERVICE CHARGE"));
    await bookStatementLine(userId, charge.id, { description: "Bank charges", lines: [{ accountCode: "6800", amount: -5 }] });
    const r = await bankReconciliationStatement(bankAccountId, "2026-10-31");
    expect([r.onlyOnStatement.length, r.ledgerBalance, r.adjustedBank, r.difference]).toEqual([0, 19845, 19845, 0]);
    const typed = await bankReconciliationStatement(bankAccountId, "2026-10-31", 19700);
    expect([typed.statementBalanceSource, typed.importedStatementBalance, typed.difference]).toEqual(["entered", 19745, -45]);
  });

  it("excluded lines are counted apart and the export states the result", async () => {
    await importBankStatement(userId, bankAccountId, ["Date,Description,Amount,Balance", "03/11/2026,TRANSFER BETWEEN OWN ACCOUNTS,1000.00,20545.00"].join("\n"), {
      date: "Date",
      description: "Description",
      amount: "Amount",
      balance: "Balance",
      dateFormat: "DD/MM/YYYY",
    });
    const [own] = await db().select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.description, "TRANSFER BETWEEN OWN ACCOUNTS"));
    await setStatementLineStatus(userId, own.id, "excluded");
    const r = await bankReconciliationStatement(bankAccountId, "2026-11-30");
    expect([r.excludedLines, r.excludedAmount, r.difference]).toEqual([1, 1000, 1000]);
    const doc = await bankReconciliationDoc(bankAccountId, "2026-10-31");
    expect(doc.kpis.map((k) => k.value)).toEqual([19845, 19845, 0]);
    expect(doc.sheets.map((x) => x.name)).toEqual(["Reconciliation", "Deposits in transit", "Unpresented payments", "Not in ledger"]);
  });
});

describe("SST export", () => {
  it("reports Shopify's tax lines for the period, less tax refunded in it", async () => {
    const [o] = await db().insert(schema.orders).values({ orderNumber: "9001", processedAt: new Date("2026-10-12T10:00:00+08:00"), netSales: "100.00", totalTax: "8.00" }).returning({ id: schema.orders.id });
    await db().insert(schema.orderTaxLines).values({ orderId: o.id, title: "SST", rate: "0.08", amount: "8.00" });
    await db().insert(schema.orderRefunds).values({ orderId: o.id, refundedAt: new Date("2026-10-20T10:00:00+08:00"), taxRefunded: "2.00" });
    const doc = await sstDoc({ start: "2026-10-01", end: "2026-10-31" });
    expect(doc.kpis.map((k) => k.value)).toEqual([8, 2, 6, 100]);
    expect(doc.sheets[0].rows[0]).toMatchObject({ title: "SST", rate: 0.08, orders: 1, tax: 8 });
    const empty = await sstDoc({ start: "2026-09-01", end: "2026-09-30" });
    expect(empty.kpis.map((k) => k.value)).toEqual([0, 0, 0, 0]);
  });
});
