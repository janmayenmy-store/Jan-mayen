/**
 * Accounting engine validation (audit tests 1–7 plus posting controls), run on the isolated test database.
 *
 * Sales enter the ERP only as Shopify orders, so Tests 1–3 drive a scripted Shopify order through the real
 * sync and posting code. Purchases, expenses, journals and bank reconciliation use the ERP's own services.
 * Every expected figure is the textbook double entry for the scenario; a failure means the engine disagrees.
 */
import { and, eq, like, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncCustomers, syncInventory, syncOrders, syncProducts } from "@/lib/integrations/shopify/sync";
import type { SOrder } from "@/lib/integrations/shopify/types";
import { accountBalances } from "@/lib/services/ledger";
import {
  bookStatementLine,
  createExpense,
  createManualJournal,
  importBankStatement,
  matchStatementLine,
  postOpeningInventory,
  receivables,
  reconciliationSuggestions,
  reconciliationSummary,
  reverseJournal,
} from "@/lib/services/accounting";
import {
  createGoodsReceipt,
  createPurchaseOrder,
  createSupplierInvoice,
  invoiceLinesFromReceipt,
  payablesAgeing,
  postGoodsReceipt,
  postSupplierInvoice,
  setPurchaseOrderStatus,
} from "@/lib/services/purchasing";
import { balanceSheet, profitAndLoss, trialBalance } from "@/lib/services/analytics/finance";
import { createAsset, runDepreciation } from "@/lib/services/fixed-assets";
import { inventoryValuation } from "@/lib/services/analytics/inventory";
import { saveSettings } from "@/lib/settings";
import { CUSTOMER, FakeShopifyClient, ITEM_S, ITEM_XS, ORDER_1002, PRODUCT, SHOP, VARIANTS, V_XS, levels, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";

const m = (amount: string) => ({ shopMoney: { amount } });
const LINE = "gid://shopify/LineItem/30010000000011";
const TXN = "gid://shopify/OrderTransaction/30010000000021";

/** Order #3001: 2 × RM 500, no discount, shipping or tax; paid by bank transfer two days later. */
const saleOrder = (paid: boolean): SOrder => ({
  ...ORDER_1002,
  id: "gid://shopify/Order/30010000000001",
  name: "#3001",
  createdAt: "2026-12-05T02:00:00Z",
  processedAt: "2026-12-05T02:00:00Z",
  updatedAt: paid ? "2026-12-07T02:00:00Z" : "2026-12-06T02:00:00Z",
  taxesIncluded: false,
  displayFinancialStatus: paid ? "PAID" : "PENDING",
  displayFulfillmentStatus: "FULFILLED",
  returnStatus: "NO_RETURN",
  discountCodes: [],
  subtotalPriceSet: m("1000.0"),
  totalPriceSet: m("1000.0"),
  totalDiscountsSet: m("0.0"),
  totalShippingPriceSet: m("0.0"),
  totalRefundedSet: m("0.0"),
  currentTotalPriceSet: m("1000.0"),
  shippingLines: { nodes: [] },
  lineItems: {
    pageInfo: { hasNextPage: false, endCursor: null },
    nodes: [{ ...ORDER_1002.lineItems.nodes[0], id: LINE, quantity: 2, currentQuantity: 2, originalUnitPriceSet: m("500.0"), discountedUnitPriceAfterAllDiscountsSet: m("500.0") }],
  },
  refunds: [],
  transactions: [
    { id: TXN, kind: "SALE", status: paid ? "SUCCESS" : "PENDING", gateway: "Bank Deposit", processedAt: paid ? "2026-12-07T02:00:00Z" : "2026-12-05T02:00:00Z", amountSet: m("1000.0"), fees: [] },
  ],
  fulfillments: [
    {
      ...ORDER_1002.fulfillments[0],
      id: "gid://shopify/Fulfillment/30010000000031",
      createdAt: "2026-12-06T02:00:00Z",
      updatedAt: "2026-12-06T02:00:00Z",
      fulfillmentLineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ lineItem: { id: LINE }, quantity: 2 }] },
    },
  ],
  customerJourneySummary: null,
});

// Catalogue: the kebaya sells at RM 500 and costs RM 250 a unit; 10 units on the shelf at go-live.
const variants = VARIANTS.map((v) => ({ ...v, price: "500.00", compareAtPrice: null, inventoryItem: { ...v.inventoryItem, unitCost: { amount: "250.0", currencyCode: "MYR" } } }));
let orders: SOrder[] = [];
const fake = new FakeShopifyClient({
  ShopInfo: () => SHOP,
  Products: () => ({ products: page([PRODUCT]) }),
  ProductById: () => ({ product: PRODUCT }),
  Variants: () => ({ productVariants: page(variants) }),
  Customers: () => ({ customers: page([CUSTOMER]) }),
  CustomerById: () => ({ customer: CUSTOMER }),
  Orders: () => ({ orders: page(orders) }),
  LocationLevels: () => ({ location: { inventoryLevels: page(levels({ [ITEM_XS]: 10, [ITEM_S]: 0 }, "2026-12-01T00:00:00Z")) } }),
});

let userId: string;
/** Approves what userId raises: nobody approves their own documents. */
let approverId: string;
let bankAccountId: string;
let supplierId: string;

const bal = async (code: string, to = "2099-12-31") => ((await accountBalances(db(), { to, codes: [code] }))[0]?.netSen ?? 0) / 100;

/** The lines a source document posted, as [account, debit, credit], netted per account across its entries. */
async function posted(sourceType: string, sourceId: string, eventPrefix: string) {
  const rows = await db()
    .select({ code: schema.accounts.code, net: sql<string>`SUM(${schema.journalLines.debit} - ${schema.journalLines.credit})` })
    .from(schema.journalLines)
    .innerJoin(schema.journalEntries, eq(schema.journalEntries.id, schema.journalLines.journalEntryId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.journalLines.accountId))
    .where(and(eq(schema.journalEntries.sourceType, sourceType), eq(schema.journalEntries.sourceId, sourceId), like(schema.journalEntries.sourceEvent, `${eventPrefix}%`)))
    .groupBy(schema.accounts.code)
    .orderBy(schema.accounts.code);
  return rows.map((r) => [r.code, Math.max(Number(r.net), 0), Math.max(-Number(r.net), 0)]).filter(([, d, c]) => d !== 0 || c !== 0);
}

/** The database's own error message behind a rejected query. */
async function dbError(p: Promise<unknown>) {
  try {
    await p;
  } catch (e) {
    const err = e as { message?: string; cause?: { message?: string } };
    return err.cause?.message ?? err.message ?? String(e);
  }
  return "no error";
}

const journalCount = async () => Number((await db().execute(sql`SELECT COUNT(*)::int AS n FROM journal_entries`)).rows[0].n);

beforeAll(async () => {
  await resetDatabase();
  setShopifyClientOverride(fake);
  const [u] = await db().insert(schema.users).values({ email: "auditor@example.com", name: "Audit", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  [{ id: approverId }] = await db().insert(schema.users).values({ email: "accounting-approver@example.com", name: "Approver", role: "finance_manager", passwordHash: "x" }).returning();
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
  const [s] = await db().insert(schema.suppliers).values({ code: "TEX1", name: "Example Textiles Sdn Bhd", paymentTermsDays: 30 }).returning();
  supplierId = s.id;

  // Go-live: partners put RM 10,000 into the bank; opening stock from Shopify is valued and brought onto the books.
  await createManualJournal(userId, { date: "2026-12-01", description: "Partners' capital", lines: [{ accountCode: "1010", debit: 10000 }, { accountCode: "3000", credit: 10000 }] });
  await syncProducts({ trigger: "manual" });
  await syncInventory({ trigger: "manual" });
  await postOpeningInventory(userId, "2026-12-01");
});
afterAll(async () => {
  setShopifyClientOverride(null);
  await closeDb();
});

describe("Accounting engine validation", () => {
  it("opening stock is valued at cost against opening balance equity", async () => {
    expect(await bal("1200")).toBe(2500);
    expect(await bal("3900")).toBe(-2500);
  });

  it("Test 1: a RM 1,000 sale debits receivables and credits sales", async () => {
    orders = [saleOrder(false)];
    await syncCustomers({ trigger: "manual" });
    await syncOrders({ trigger: "manual" });
    expect(await posted("shopify_order", saleOrder(false).id, "sale")).toEqual([
      ["1100", 1000, 0],
      ["4000", 0, 1000],
    ]);
    const ar = await receivables();
    expect(ar.reduce((a, r) => a + r.outstanding, 0)).toBe(1000);
    expect(await bal("1100")).toBe(1000);
  });

  it("Test 2: cost of the two units (RM 250 each) moves from inventory to COGS", async () => {
    expect(await posted("shopify_order", saleOrder(false).id, "cogs")).toEqual([
      ["1200", 0, 500],
      ["5000", 500, 0],
    ]);
    expect(await bal("1200")).toBe(2000);
  });

  it("Test 3: the customer's RM 1,000 payment debits the bank and clears the receivable", async () => {
    orders = [saleOrder(true)];
    await syncOrders({ trigger: "manual" });
    expect(await posted("shopify_transaction", TXN, "payment")).toEqual([
      ["1010", 1000, 0],
      ["1100", 0, 1000],
    ]);
    expect(await bal("1100")).toBe(0);
    expect(await receivables()).toEqual([]);
  });

  it("re-syncing the same order posts nothing twice", async () => {
    const before = await journalCount();
    await syncOrders({ trigger: "manual" });
    await syncOrders({ trigger: "manual" });
    expect(await journalCount()).toBe(before);
  });

  it("Test 4: RM 2,000 of stock bought on credit ends as Dr inventory / Cr payables (via goods received not invoiced)", async () => {
    const [p] = await db().insert(schema.products).values({ title: "Batik Wrap Dress", source: "erp", defaultSupplierId: supplierId }).returning();
    const [v] = await db().insert(schema.variants).values({ productId: p.id, title: "Indigo / M", color: "Indigo", size: "M", price: "500.00" }).returning();
    const [wh] = await db().select().from(schema.warehouses).where(eq(schema.warehouses.code, "ERP-MAIN"));
    const po = await createPurchaseOrder(userId, { supplierId, orderDate: "2026-12-02", lines: [{ variantId: v.id, quantity: 8, unitCost: 250 }] });
    await setPurchaseOrderStatus(po.id, approverId, "approve");
    const [pol] = await db().select().from(schema.purchaseOrderLines).where(eq(schema.purchaseOrderLines.purchaseOrderId, po.id));
    const grn = await createGoodsReceipt(userId, { purchaseOrderId: po.id, warehouseId: wh.id, receivedDate: "2026-12-08", lines: [{ purchaseOrderLineId: pol.id, quantity: 8 }], charges: [] });
    await postGoodsReceipt(grn.id, userId);
    expect(await posted("goods_receipt", grn.id, "main")).toEqual([
      ["1200", 2000, 0],
      ["2100", 0, 2000],
    ]);
    const inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "ET-0091", goodsReceiptId: grn.id, invoiceDate: "2026-12-09", lines: await invoiceLinesFromReceipt(grn.id) });
    await postSupplierInvoice(inv.id, userId);
    expect(await posted("supplier_invoice", inv.id, "main")).toEqual([
      ["2000", 0, 2000],
      ["2100", 2000, 0],
    ]);
    expect([await bal("1200"), await bal("2100"), await bal("2000")]).toEqual([4000, 0, -2000]);
    // The same supplier invoice number cannot be entered twice (checked in the service; a unique index backs it up).
    await expect(createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "ET-0091", invoiceDate: "2026-12-09", lines: [{ description: "Dup", accountCode: "6990", quantity: 1, unitPrice: 1 }] })).rejects.toThrow(
      /already recorded as SI-/,
    );
  });

  it("Test 5: RM 1,500 rent paid from the bank debits rental expense", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Rental"));
    const e = await createExpense(userId, { expenseDate: "2026-12-10", categoryId: cat.id, description: "Studio rent, December", amount: 1500, paymentMethod: "bank", bankAccountId });
    expect(await posted("expense", e.id, "main")).toEqual([
      ["1010", 0, 1500],
      ["6600", 1500, 0],
    ]);
  });

  it("Test 6: equipment bought from the bank is registered and depreciated by the monthly run, RM 100 a month", async () => {
    // Before Phase 1 this could only be done by manual journal; fixed-asset accounts now refuse manual postings.
    await expect(
      createManualJournal(userId, { date: "2026-12-12", description: "Office equipment", lines: [{ accountCode: "1500", debit: 6000 }, { accountCode: "1010", credit: 6000 }] }),
    ).rejects.toThrow(/fixed-asset account/);
    const [cat] = await db().select().from(schema.assetCategories).where(eq(schema.assetCategories.name, "Office equipment"));
    await createAsset(userId, { name: "Office equipment", categoryId: cat.id, acquisitionDate: "2026-12-12", cost: 6000, usefulLifeMonths: 60, funding: "bank", bankAccountId });
    // RM 6,000 over 60 months, nil residual = RM 100 a month, worked out by the system.
    const run = await runDepreciation(userId, "2026-12");
    expect(run.total).toBe("100.00");
    expect([await bal("1500"), await bal("1510"), await bal("6900")]).toEqual([6000, -100, 100]);
  });

  it("Test 7: trial balance, balance sheet, retained earnings and subledgers reconcile", async () => {
    const tb = await trialBalance("2026-12-31");
    const dr = tb.rows.reduce((a, r) => a + r.debit, 0);
    const cr = tb.rows.reduce((a, r) => a + r.credit, 0);
    expect(Math.round(dr * 100)).toBe(Math.round(cr * 100));

    const pl = await profitAndLoss({ start: "2026-12-01", end: "2026-12-31" });
    expect(pl.netProfit).toBe(-1100); // 1,000 sales − 500 COGS − 1,500 rent − 100 depreciation

    const bs = await balanceSheet("2026-12-31");
    expect(bs.difference).toBe(0);
    expect(bs.totalAssets).toBe(13400); // bank 3,500 + inventory 4,000 + equipment 6,000 − 100
    expect(bs.totalLiabilities).toBe(2000);
    expect(bs.currentYearProfit).toBe(-1100);
    expect(bs.totalEquity).toBe(11400); // capital 10,000 + opening 2,500 − 1,100

    // Next financial year: the loss has moved into retained earnings (computed; no closing entry is posted).
    const next = await balanceSheet("2027-01-31");
    expect(next.retainedEarnings).toBe(-1100);
    expect(next.currentYearProfit).toBe(0);
    expect(next.difference).toBe(0);

    // Subledgers.
    expect((await receivables()).reduce((a, r) => a + r.outstanding, 0)).toBe(await bal("1100"));
    expect((await payablesAgeing()).reduce((a, r) => a + r.total, 0)).toBe(-(await bal("2000")));
    expect((await inventoryValuation()).value).toBe(await bal("1200"));
  });

  it("Test 7 (bank): statement lines match the cashbook; the difference is the unpresented payment and an unrecorded charge", async () => {
    const csv = [
      "Date,Description,Amount,Balance",
      "01/12/2026,CAPITAL INJECTION,10000.00,10000.00",
      "07/12/2026,IBG CUSTOMER #3001,1000.00,11000.00",
      "10/12/2026,RENT DEC,-1500.00,9500.00",
      "15/12/2026,SERVICE CHARGE,-12.00,9488.00",
    ].join("\n");
    await importBankStatement(userId, bankAccountId, csv, { date: "Date", description: "Description", amount: "Amount", balance: "Balance", dateFormat: "DD/MM/YYYY" });
    const suggestions = await reconciliationSuggestions(bankAccountId);
    expect(suggestions.size).toBe(3);
    for (const [statementId, matches] of suggestions) await matchStatementLine(userId, statementId, matches[0].journal_line_id);
    const [charge] = await db().select().from(schema.bankStatementLines).where(eq(schema.bankStatementLines.status, "unmatched"));
    await bookStatementLine(userId, charge.id, { description: "Bank service charge", lines: [{ accountCode: "6800", amount: -12 }] });

    const rec = await reconciliationSummary(bankAccountId, "2026-12-31");
    expect(rec.statementBalance).toBe(9488);
    expect(rec.ledgerBalance).toBe(3488);
    expect(rec.unmatchedStatementLines).toBe(0);
    expect(rec.unmatchedLedgerLines).toBe(1); // the RM 6,000 equipment payment not yet on the statement
    expect(rec.statementBalance! - 6000).toBe(rec.ledgerBalance);
  });
});

describe("Posting controls", () => {
  it("rejects unbalanced journals in the service and in the database", async () => {
    await expect(createManualJournal(userId, { date: "2026-12-15", description: "Bad", lines: [{ accountCode: "1010", debit: 10 }, { accountCode: "4900", credit: 9 }] })).rejects.toThrow(/must equal/);
    const [acct] = await db().select().from(schema.accounts).where(eq(schema.accounts.code, "1010"));
    const raw = db().transaction(async (tx) => {
      const [je] = await tx.insert(schema.journalEntries).values({ entryNo: "JE-X1", entryDate: "2026-12-15", description: "Raw unbalanced", sourceType: "manual" }).returning();
      await tx.insert(schema.journalLines).values([
        { journalEntryId: je.id, accountId: acct.id, debit: "10", credit: "0" },
        { journalEntryId: je.id, accountId: acct.id, debit: "0", credit: "9" },
      ]);
    });
    expect(await dbError(raw)).toMatch(/unbalanced/);
  });

  it("posted lines cannot be edited and the audit log cannot be deleted", async () => {
    expect(await dbError(db().execute(sql`UPDATE journal_lines SET debit = debit + 1 WHERE debit > 0`))).toMatch(/posted|cannot|immutable/i);
    expect(await dbError(db().execute(sql`DELETE FROM audit_logs`))).toMatch(/append-only|cannot|not allowed/i);
  });

  it("a locked period refuses new entries; reversals land in the open period", async () => {
    const je = await createManualJournal(userId, { date: "2026-12-16", description: "Misc income", lines: [{ accountCode: "1000", debit: 50 }, { accountCode: "4900", credit: 50 }] });
    await saveSettings("accounting", { lockDate: "2026-12-16" }, userId);
    await expect(createManualJournal(userId, { date: "2026-12-16", description: "Back-dated", lines: [{ accountCode: "1000", debit: 5 }, { accountCode: "4900", credit: 5 }] })).rejects.toThrow(/locked/);
    await reverseJournal(je!.id, userId, "Posted in error", "2026-12-17");
    expect(await bal("4900")).toBe(0);
    await saveSettings("accounting", { lockDate: "" }, userId);
  });
});
