/**
 * Phase 1b: purchase returns, supplier credit notes and payment voids, plus the cost-only fix they depend on.
 *
 *   Cost-only receipts at a Shopify location (mirror mode) are counted once: the ledger takes them when the
 *   receipt is posted, the reconciliation lists them until Shopify receives the units, and the sync then
 *   records the units against the receipt instead of valuing them again.
 *   A return leaves inventory at average cost and debits GRNI with the supplier's price; the credit note
 *   clears GRNI and reduces the payable; credits can be used on invoices or refunded.
 *   A voided payment reopens its invoices and reverses its entry and any exchange difference it settled.
 * Every scenario ends with the control accounts reconciling to nil.
 */
import { and, eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncInventory, syncProducts } from "@/lib/integrations/shopify/sync";
import { accountBalances } from "@/lib/services/ledger";
import { createManualJournal, importBankStatement, matchStatementLine, postOpeningInventory } from "@/lib/services/accounting";
import {
  allocateSupplierPayment,
  createGoodsReceipt,
  createPurchaseOrder,
  createSupplierInvoice,
  createSupplierPayment,
  postGoodsReceipt,
  postSupplierInvoice,
  setPurchaseOrderStatus,
  voidSupplierInvoice,
  voidSupplierPayment,
} from "@/lib/services/purchasing";
import {
  applySupplierCredit,
  cancelPurchaseReturn,
  createPurchaseReturn,
  createSupplierCreditNote,
  creditNoteFromReturn,
  postPurchaseReturn,
  postSupplierCreditNote,
  refundSupplierCredit,
  voidSupplierCreditNote,
} from "@/lib/services/supplier-credits";
import { reconcileAll, reconcileInventory, reconcilePayables } from "@/lib/services/reconciliation";
import { inventoryValuation } from "@/lib/services/analytics/inventory";
import { FakeShopifyClient, ITEM_S, ITEM_XS, PRODUCT, SHOP, VARIANTS, V_S, V_XS, levels, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";

let currentLevels = levels({ [ITEM_XS]: 5, [ITEM_S]: 3 }, "2026-12-01T00:00:00Z");
const fake = new FakeShopifyClient({
  ShopInfo: () => SHOP,
  Products: () => ({ products: page([PRODUCT]) }),
  ProductById: () => ({ product: PRODUCT }),
  Variants: () => ({ productVariants: page(VARIANTS) }),
  LocationLevels: () => ({ location: { inventoryLevels: page(currentLevels) } }),
});

let userId: string;
/** Approves what userId raises: nobody approves their own documents. */
let approverId: string;
let supplierId: string;
let usdSupplierId: string;
let bankAccountId: string;
let shopWh: string;
let erpWh: string;
let xs: string;
let s: string;

const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;
const invoice = async (id: string) => (await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, id)))[0];
const credit = async (id: string) => (await db().select().from(schema.supplierCreditNotes).where(eq(schema.supplierCreditNotes.id, id)))[0];
const onHand = async (variantId: string, warehouseId: string) =>
  (await db().select().from(schema.stockLevels).where(and(eq(schema.stockLevels.variantId, variantId), eq(schema.stockLevels.warehouseId, warehouseId))))[0]?.onHand ?? 0;

async function expectNil() {
  const r = await reconcileAll();
  const diffs = [r.receivables, r.payables, r.inventory, r.assetCost, r.assetDepreciation].map((x) => x.differenceSen || 0); // -0 counts as nil
  expect(diffs).toEqual([0, 0, 0, 0, 0]);
  expect(r.allClear).toBe(true);
}

/** Orders, receives and posts stock; returns the receipt and its lines. */
async function receive(opts: { supplier: string; variantId: string; qty: number; unitCost: number; warehouseId: string; date: string; charge?: number; costOnly?: boolean; currency?: string; rate?: number }) {
  const po = await createPurchaseOrder(userId, {
    supplierId: opts.supplier,
    orderDate: opts.date,
    currency: opts.currency,
    exchangeRate: opts.rate,
    lines: [{ variantId: opts.variantId, quantity: opts.qty, unitCost: opts.unitCost }],
  });
  await setPurchaseOrderStatus(po.id, approverId, "approve");
  const [pl] = await db().select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, po.id));
  const grn = await createGoodsReceipt(userId, {
    purchaseOrderId: po.id,
    warehouseId: opts.warehouseId,
    receivedDate: opts.date,
    lines: [{ purchaseOrderLineId: pl.id, quantity: opts.qty }],
    charges: opts.charge ? [{ chargeType: "shipping", amount: opts.charge, allocationMethod: "value" }] : [],
  });
  await postGoodsReceipt(grn.id, userId, { costOnly: opts.costOnly });
  const lines = await db().select().from(schema.goodsReceiptLines).where(eq(schema.goodsReceiptLines.goodsReceiptId, grn.id));
  return { po, poLine: pl, grn, lines };
}

beforeAll(async () => {
  await resetDatabase();
  setShopifyClientOverride(fake);
  const [u] = await db().insert(schema.users).values({ email: "p1b@example.com", name: "P1b", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  [{ id: approverId }] = await db().insert(schema.users).values({ email: "credits-approver@example.com", name: "Approver", role: "finance_manager", passwordHash: "x" }).returning();
  const [sup] = await db().insert(schema.suppliers).values({ code: "TEX1", name: "Example Textiles Sdn Bhd", paymentTermsDays: 30 }).returning();
  supplierId = sup.id;
  const [us] = await db().insert(schema.suppliers).values({ code: "USD1", name: "Example Fabrics Co.", currency: "USD", paymentTermsDays: 30 }).returning();
  usdSupplierId = us.id;
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
  await createManualJournal(userId, { date: "2026-12-01", description: "Partners' capital", lines: [{ accountCode: "1010", debit: 20000 }, { accountCode: "3000", credit: 20000 }] });
  await syncProducts({ trigger: "manual" });
  await syncInventory({ trigger: "manual" });
  await postOpeningInventory(userId, "2026-12-01");
  [{ id: xs }] = await db().select({ id: schema.variants.id }).from(schema.variants).where(eq(schema.variants.shopifyId, V_XS));
  [{ id: s }] = await db().select({ id: schema.variants.id }).from(schema.variants).where(eq(schema.variants.shopifyId, V_S));
  [{ id: shopWh }] = await db().select({ id: schema.warehouses.id }).from(schema.warehouses).where(eq(schema.warehouses.type, "shopify_location"));
  [{ id: erpWh }] = await db().select({ id: schema.warehouses.id }).from(schema.warehouses).where(eq(schema.warehouses.code, "ERP-MAIN"));
});
afterAll(async () => {
  setShopifyClientOverride(null);
  await closeDb();
});

let costOnlyGrn: Awaited<ReturnType<typeof receive>>;

describe("cost-only receipts at a Shopify location are counted once", () => {
  it("the receipt is in the ledger and listed as a timing item until Shopify receives the units", async () => {
    expect([await bal("1200"), (await inventoryValuation()).value]).toEqual([480, 480]);
    costOnlyGrn = await receive({ supplier: supplierId, variantId: xs, qty: 2, unitCost: 60, warehouseId: shopWh, date: "2026-12-03", costOnly: true });
    const rec = await reconcileInventory();
    expect([await bal("1200"), (await inventoryValuation()).value]).toEqual([600, 480]);
    expect(rec.items.map((i) => [i.label, i.amountSen])).toEqual([["Costed on cost-only receipts or returns, not yet moved in Shopify", 12000]]);
    expect(rec.status).toBe("nil");
  });

  it("when Shopify receives them, the sync records them against the receipt and values nothing again", async () => {
    currentLevels = levels({ [ITEM_XS]: 7, [ITEM_S]: 3 }, "2026-12-04T00:00:00Z");
    await syncInventory({ trigger: "manual" });
    expect([await bal("1200"), (await inventoryValuation()).value, await bal("5010")]).toEqual([600, 600, 0]);
    const [mv] = await db().select().from(schema.stockMovements).where(and(eq(schema.stockMovements.referenceType, "grn"), eq(schema.stockMovements.referenceId, costOnlyGrn.grn.id)));
    expect([mv.movementType, mv.quantity, mv.source]).toEqual(["purchase_receipt", 2, "shopify"]);
    const rec = await reconcileInventory();
    expect([rec.items.length, rec.status]).toEqual([0, "nil"]);
  });

  it("only the expected units are matched: a larger increase leaves the rest as a Shopify-side change", async () => {
    const r = await receive({ supplier: supplierId, variantId: s, qty: 1, unitCost: 60, warehouseId: shopWh, date: "2026-12-04", costOnly: true });
    expect(r.grn.id).toBeTruthy();
    currentLevels = levels({ [ITEM_XS]: 7, [ITEM_S]: 5 }, "2026-12-04T06:00:00Z"); // 1 expected + 1 found
    await syncInventory({ trigger: "manual" });
    expect(await bal("5010")).toBe(-60); // the one found unit only
    await expectNil();
  });
});

describe("returning goods to a supplier and the supplier's credit note", () => {
  let rcv: Awaited<ReturnType<typeof receive>>;
  let inv: { id: string };
  let returnId: string;

  it("a return leaves stock at average cost, debits GRNI with the supplier's price and books the difference", async () => {
    // 10 × S at RM 50 into the ERP warehouse with RM 10 freight: RM 51 landed. With the 5 at RM 60 in Shopify,
    // S now averages (5 × 60 + 10 × 51) / 15 = RM 54.
    rcv = await receive({ supplier: supplierId, variantId: s, qty: 10, unitCost: 50, warehouseId: erpWh, date: "2026-12-05", charge: 10 });
    inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "TX-100", invoiceDate: "2026-12-05", goodsReceiptId: rcv.grn.id, lines: [{ description: "Size S", accountCode: "2100", quantity: 10, unitPrice: 50 }] });
    await postSupplierInvoice(inv.id, userId);
    const [v] = await db().select().from(schema.variants).where(eq(schema.variants.id, s));
    expect(Number(v.avgCost)).toBe(54);
    const before = { inv: await bal("1200"), grni: await bal("2100") };
    const ret = await createPurchaseReturn(userId, { goodsReceiptId: rcv.grn.id, returnDate: "2026-12-08", reason: "Wrong shade", lines: [{ goodsReceiptLineId: rcv.lines[0].id, quantity: 2 }] });
    returnId = ret.id;
    const posted = await postPurchaseReturn(ret.id, userId);
    expect([posted.inventory, posted.supplierPrice, posted.variance]).toEqual(["108.00", "100.00", "8.00"]);
    expect([(await bal("1200")) - before.inv, (await bal("2100")) - before.grni, await bal("5020")]).toEqual([-108, 100, 8]);
    expect(await onHand(s, erpWh)).toBe(8);
    const [pl] = await db().select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.id, rcv.poLine.id));
    expect(pl.quantityReceived).toBe(8);
    const [po] = await db().select().from(schema.purchaseOrders).where(eq(schema.purchaseOrders.id, rcv.po.id));
    expect(po.status).toBe("partially_received");
    await expectNil();
  });

  it("refuses returning more than was received, counting draft returns", async () => {
    const draft = await createPurchaseReturn(userId, { goodsReceiptId: rcv.grn.id, returnDate: "2026-12-08", reason: "Damaged", lines: [{ goodsReceiptLineId: rcv.lines[0].id, quantity: 8 }] });
    await expect(createPurchaseReturn(userId, { goodsReceiptId: rcv.grn.id, returnDate: "2026-12-08", reason: "Damaged", lines: [{ goodsReceiptLineId: rcv.lines[0].id, quantity: 1 }] })).rejects.toThrow(/Only 0 of the 10/);
    await cancelPurchaseReturn(draft.id, userId);
    await expect(postPurchaseReturn(draft.id, userId)).rejects.toThrow(/already posted or cancelled/);
  });

  it("the credit note for the return clears GRNI and is used on the invoice straight away", async () => {
    const suggested = await creditNoteFromReturn(returnId);
    expect(suggested!.lines.map((l) => [l.accountCode, l.quantity, l.unitPrice])).toEqual([["2100", 2, 50]]);
    const cn = await createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: "CN-7", creditDate: "2026-12-09", supplierInvoiceId: inv.id, purchaseReturnId: returnId, lines: suggested!.lines });
    const grniBefore = await bal("2100");
    const r = await postSupplierCreditNote(cn.id, userId);
    expect(r.appliedMyr).toBe("100.00");
    expect((await bal("2100")) - grniBefore).toBe(-100);
    expect([(await invoice(inv.id)).status, (await invoice(inv.id)).amountPaidMyr]).toEqual(["partially_paid", "100.00"]);
    expect((await credit(cn.id)).status).toBe("applied");
    await expect(createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: "CN-7B", creditDate: "2026-12-09", purchaseReturnId: returnId, lines: suggested!.lines })).rejects.toThrow(/already has credit note/);
    await expect(createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: "CN-7", creditDate: "2026-12-09", lines: suggested!.lines })).rejects.toThrow(/already recorded/);
    await expectNil();
  });

  it("a credit not tied to an invoice waits as supplier credit, then is used on an invoice", async () => {
    const cn = await createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: "CN-8", creditDate: "2026-12-10", note: "Rebate on late delivery", lines: [{ description: "Rebate", accountCode: "6100", quantity: 1, unitPrice: 30 }] });
    await postSupplierCreditNote(cn.id, userId);
    expect(await bal("6100")).toBe(-30);
    const row = (await reconcilePayables()).rows.find((x) => x.supplierId === supplierId)!;
    expect(row.unappliedCreditSen).toBe(3000);
    await expectNil();
    await expect(applySupplierCredit(userId, cn.id, [{ supplierInvoiceId: inv.id, amount: 31 }])).rejects.toThrow(/Only RM 30.00/);
    await applySupplierCredit(userId, cn.id, [{ supplierInvoiceId: inv.id, amount: 30 }]);
    expect((await invoice(inv.id)).amountPaidMyr).toBe("130.00");
    expect((await credit(cn.id)).status).toBe("applied");
    await expectNil();
  });

  it("a refund received on a credit note posts Dr bank, Cr payables", async () => {
    const cn = await createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: "CN-9", creditDate: "2026-12-10", lines: [{ description: "Overcharge on courier", accountCode: "6100", quantity: 1, unitPrice: 50 }] });
    await postSupplierCreditNote(cn.id, userId);
    const bankBefore = await bal("1010");
    await refundSupplierCredit(userId, cn.id, { date: "2026-12-11", bankAccountId, amount: 50, reference: "IBG 1234" });
    expect((await bal("1010")) - bankBefore).toBe(50);
    expect((await credit(cn.id)).status).toBe("applied");
    await expect(refundSupplierCredit(userId, cn.id, { date: "2026-12-11", bankAccountId, amount: 1 })).rejects.toThrow(/nothing left to use/);
    await expectNil();
  });

  it("a credit note can be voided until it is used, and credit notes cannot reach stock, payables or fixed assets", async () => {
    const cn = await createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: "CN-10", creditDate: "2026-12-10", lines: [{ description: "Keyed twice", accountCode: "6100", quantity: 1, unitPrice: 20 }] });
    await postSupplierCreditNote(cn.id, userId);
    await voidSupplierCreditNote(cn.id, userId, "Duplicate of CN-9");
    expect((await credit(cn.id)).status).toBe("void");
    await expectNil();
    const used = (await db().select().from(schema.supplierCreditNotes).where(eq(schema.supplierCreditNotes.supplierCreditNoteNo, "CN-8")))[0];
    await expect(voidSupplierCreditNote(used.id, userId, "test")).rejects.toThrow(/cannot be voided/);
    for (const code of ["1200", "2000", "1500", "1510"]) {
      await expect(createSupplierCreditNote(userId, { supplierId, supplierCreditNoteNo: `X-${code}`, creditDate: "2026-12-10", lines: [{ description: "x", accountCode: code, quantity: 1, unitPrice: 1 }] })).rejects.toThrow(/Account/);
    }
    // An invoice with credit used on it cannot be voided either.
    await expect(voidSupplierInvoice(inv.id, userId, "test")).rejects.toThrow(/payments allocated/);
  });
});

describe("voiding a supplier payment", () => {
  it("reopens the invoices it paid and reverses its entry", async () => {
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.supplierInvoiceNo, "TX-100"));
    const bankBefore = await bal("1010");
    const pay = await createSupplierPayment(userId, { supplierId, paymentDate: "2026-12-12", bankAccountId, amount: 400, allocations: [{ supplierInvoiceId: inv.id, amount: 370 }] });
    expect((await invoice(inv.id)).status).toBe("paid");
    await expectNil();
    const r = await voidSupplierPayment(userId, pay.id, "Paid from the wrong account");
    expect(r.invoicesReopened).toBe(1);
    expect([(await invoice(inv.id)).status, (await invoice(inv.id)).amountPaidMyr]).toEqual(["partially_paid", "130.00"]);
    expect(await bal("1010")).toBe(bankBefore);
    const [p] = await db().select().from(schema.supplierPayments).where(eq(schema.supplierPayments.id, pay.id));
    expect([p.status, p.voidReason]).toEqual(["void", "Paid from the wrong account"]);
    await expect(voidSupplierPayment(userId, pay.id, "again")).rejects.toThrow(/already void/);
    await expect(allocateSupplierPayment(userId, pay.id, [{ supplierInvoiceId: inv.id, amount: 1 }])).rejects.toThrow(/is void/);
    await expectNil();
  });

  it("reverses the exchange difference a settling payment posted", async () => {
    const usd = await createSupplierInvoice(userId, { supplierId: usdSupplierId, supplierInvoiceNo: "USD-1", invoiceDate: "2026-12-07", currency: "USD", exchangeRate: 4.7, lines: [{ description: "Lace", accountCode: "6990", quantity: 1, unitPrice: 100 }] });
    await postSupplierInvoice(usd.id, userId);
    const pay = await createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-09", bankAccountId, amount: 465, allocations: [{ supplierInvoiceId: usd.id, amount: 465, settle: true }] });
    expect([await bal("4910"), (await invoice(usd.id)).status]).toEqual([-5, "paid"]);
    await voidSupplierPayment(userId, pay.id, "Rate was wrong");
    expect([await bal("4910"), (await invoice(usd.id)).status, (await invoice(usd.id)).amountPaidMyr]).toEqual([0, "posted", "0.00"]);
    await expectNil();
  });

  it("refuses a payment already matched to a bank statement line", async () => {
    const [inv] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.supplierInvoiceNo, "TX-100"));
    const pay = await createSupplierPayment(userId, { supplierId, paymentDate: "2026-12-13", bankAccountId, amount: 370, allocations: [{ supplierInvoiceId: inv.id, amount: 370 }] });
    await importBankStatement(userId, bankAccountId, ["Date,Description,Amount", "13/12/2026,IBG EXAMPLE TEXTILES,-370.00"].join("\n"), { date: "Date", description: "Description", amount: "Amount", dateFormat: "DD/MM/YYYY" });
    const [line] = await db().select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.status, "unmatched"));
    const [je] = await db().select().from(schema.journalEntries).where(and(eq(schema.journalEntries.sourceType, "supplier_payment"), eq(schema.journalEntries.sourceId, pay.id)));
    const [bankLine] = await db()
      .select({ id: schema.journalLines.id })
      .from(schema.journalLines)
      .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
      .where(and(eq(schema.journalLines.journalEntryId, je.id), eq(schema.accounts.code, "1010")));
    await matchStatementLine(userId, line.id, bankLine.id);
    await expect(voidSupplierPayment(userId, pay.id, "test")).rejects.toThrow(/matched to a bank statement line/);
    await expectNil();
  });
});

describe("returns from a Shopify location in mirror mode", () => {
  it("are refused unless posted cost-only; cost-only leaves the ledger now and the units when Shopify drops", async () => {
    const ret = await createPurchaseReturn(userId, { goodsReceiptId: costOnlyGrn.grn.id, returnDate: "2026-12-14", reason: "Faulty zip", lines: [{ goodsReceiptLineId: costOnlyGrn.lines[0].id, quantity: 1 }] });
    await expect(postPurchaseReturn(ret.id, userId)).rejects.toThrow(/mirrors Shopify/);
    const invBefore = await bal("1200");
    await postPurchaseReturn(ret.id, userId, { costOnly: true });
    expect((await bal("1200")) - invBefore).toBe(-60);
    expect(await onHand(xs, shopWh)).toBe(7); // Shopify has not changed yet
    let rec = await reconcileInventory();
    expect(rec.items.map((i) => i.amountSen)).toEqual([-6000]);
    expect(rec.status).toBe("nil");
    currentLevels = levels({ [ITEM_XS]: 6, [ITEM_S]: 5 }, "2026-12-14T06:00:00Z");
    const shrinkBefore = await bal("5010");
    await syncInventory({ trigger: "manual" });
    expect(await bal("5010")).toBe(shrinkBefore);
    const [mv] = await db().select().from(schema.stockMovements).where(and(eq(schema.stockMovements.referenceType, "purchase_return"), eq(schema.stockMovements.referenceId, ret.id)));
    expect([mv.movementType, mv.quantity]).toEqual(["purchase_return", -1]);
    rec = await reconcileInventory();
    expect([rec.items.length, rec.status]).toEqual([0, "nil"]);
    await expectNil();
  });
});

describe("exchange rates on purchasing documents are entered, never assumed", () => {
  it("refuses a foreign-currency order, invoice or credit note without its rate, and an MYR one at any rate but 1", async () => {
    const line = { description: "Lace", accountCode: "6990", quantity: 1, unitPrice: 100 };
    await expect(createPurchaseOrder(userId, { supplierId: usdSupplierId, orderDate: "2026-12-15", currency: "USD", exchangeRate: null, lines: [{ variantId: xs, quantity: 1, unitCost: 10 }] })).rejects.toThrow(
      /exchange rate from USD to MYR/,
    );
    await expect(createSupplierInvoice(userId, { supplierId: usdSupplierId, supplierInvoiceNo: "USD-NORATE", invoiceDate: "2026-12-15", currency: "USD", lines: [line] })).rejects.toThrow(/exchange rate from USD to MYR/);
    await expect(createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "MYR-RATE", invoiceDate: "2026-12-15", currency: "MYR", exchangeRate: 4.2, lines: [line] })).rejects.toThrow(/must be 1/);
    // No invoice to take a rate from, and the supplier invoices in USD: the rate must be given.
    await expect(createSupplierCreditNote(userId, { supplierId: usdSupplierId, supplierCreditNoteNo: "R-NORATE", creditDate: "2026-12-15", lines: [{ ...line, accountCode: "6100" }] })).rejects.toThrow(
      /exchange rate from USD to MYR/,
    );
    const cn = await createSupplierCreditNote(userId, { supplierId: usdSupplierId, supplierCreditNoteNo: "R-RATE", creditDate: "2026-12-15", exchangeRate: 4.5, lines: [{ ...line, accountCode: "6100" }] });
    expect([cn.currency, cn.exchangeRate, cn.totalMyr]).toEqual(["USD", "4.500000", "450.00"]);
    await voidSupplierCreditNote(cn.id, userId, "test only");
    await expectNil();
  });
});
