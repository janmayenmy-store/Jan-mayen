/**
 * Shopify refunds, gift cards and store credit (Phase 1 P1d: sales are Shopify only).
 *
 * Scripted orders in the real API shape go through the real sync and posting code:
 *   #4001  kebaya RM 110 + RM 50 gift card + RM 8 shipping, paid by bank deposit
 *   #4002  kebaya RM 110 paid RM 50 by gift card and RM 60 by bank deposit
 *   #4003  kebaya RM 110 paid by bank deposit, returned and refunded to Shopify store credit
 *   #4004  RM 30 gift card sold, then refunded to the bank (an exchange on it is not processed yet)
 *   #4005  kebaya RM 110 paid, with a processed native exchange (flagged for a check, not guessed at)
 *
 * Expected figures are the textbook entries: a gift card sold is owed to its holder until spent (2400), not
 * sales; spending one or refunding to store credit moves that balance, not money.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncCustomers, syncOrders, syncProducts } from "@/lib/integrations/shopify/sync";
import type { SLineItem, SOrder, STransaction } from "@/lib/integrations/shopify/types";
import { accountBalances } from "@/lib/services/ledger";
import { reconcileReceivables } from "@/lib/services/reconciliation";
import { CUSTOMER, FakeShopifyClient, LOCATION_ID, ORDER_1002, PRODUCT, SHOP, VARIANTS, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";

const m = (amount: string) => ({ shopMoney: { amount } });
const gid = (type: string, n: number) => `gid://shopify/${type}/40${String(n).padStart(11, "0")}`;

const kebaya = (id: string, currentQuantity = 1): SLineItem => ({
  ...ORDER_1002.lineItems.nodes[0],
  id,
  quantity: 1,
  currentQuantity,
  originalUnitPriceSet: m("110.0"),
  discountedUnitPriceAfterAllDiscountsSet: m("110.0"),
});
const giftCard = (id: string, value: string, currentQuantity = 1): SLineItem => ({
  id,
  sku: null,
  name: "JAN MAYEN Gift Card - RM " + value,
  title: "JAN MAYEN Gift Card",
  variantTitle: `RM ${value}`,
  quantity: 1,
  currentQuantity,
  isGiftCard: true,
  variant: null,
  product: null,
  originalUnitPriceSet: m(value),
  discountedUnitPriceAfterAllDiscountsSet: m(value),
  taxLines: [],
});
const txn = (n: number, kind: string, gateway: string, amount: string, at: string): STransaction => ({ id: gid("OrderTransaction", n), kind, status: "SUCCESS", gateway, processedAt: at, amountSet: m(amount), fees: [] });

function order(n: number, at: string, o: Partial<SOrder>): SOrder {
  return {
    ...ORDER_1002,
    id: gid("Order", n),
    name: `#${n}`,
    createdAt: at,
    processedAt: at,
    updatedAt: at,
    taxesIncluded: false,
    displayFinancialStatus: "PAID",
    displayFulfillmentStatus: "UNFULFILLED",
    returnStatus: "NO_RETURN",
    discountCodes: [],
    totalDiscountsSet: m("0.0"),
    totalTaxSet: m("0.0"),
    totalShippingPriceSet: m("0.0"),
    totalRefundedSet: m("0.0"),
    shippingLines: { nodes: [] },
    refunds: [],
    returns: { nodes: [] },
    fulfillments: [],
    customerJourneySummary: null,
    ...o,
  } as SOrder;
}
const lines = (...nodes: SLineItem[]) => ({ pageInfo: { hasNextPage: false, endCursor: null }, nodes });

const ORDERS: SOrder[] = [
  order(4001, "2026-12-02T02:00:00Z", {
    subtotalPriceSet: m("160.0"),
    totalPriceSet: m("168.0"),
    currentTotalPriceSet: m("168.0"),
    totalShippingPriceSet: m("8.0"),
    shippingLines: { nodes: [{ title: "Standard", code: "STD", originalPriceSet: m("8.0"), discountedPriceSet: m("8.0") }] },
    lineItems: lines(kebaya(gid("LineItem", 11)), giftCard(gid("LineItem", 12), "50.0")),
    transactions: [txn(1, "SALE", "Bank Deposit", "168.0", "2026-12-02T03:00:00Z")],
  }),
  order(4002, "2026-12-04T02:00:00Z", {
    subtotalPriceSet: m("110.0"),
    totalPriceSet: m("110.0"),
    currentTotalPriceSet: m("110.0"),
    paymentGatewayNames: ["gift_card", "Bank Deposit"],
    lineItems: lines(kebaya(gid("LineItem", 21))),
    transactions: [txn(2, "SALE", "gift_card", "50.0", "2026-12-04T02:00:00Z"), txn(3, "SALE", "Bank Deposit", "60.0", "2026-12-04T03:00:00Z")],
  }),
  order(4003, "2026-12-05T02:00:00Z", {
    updatedAt: "2026-12-08T02:00:00Z",
    displayFinancialStatus: "REFUNDED",
    returnStatus: "RETURNED",
    subtotalPriceSet: m("110.0"),
    totalPriceSet: m("110.0"),
    totalRefundedSet: m("110.0"),
    currentTotalPriceSet: m("0.0"),
    lineItems: lines(kebaya(gid("LineItem", 31), 0)),
    refunds: [
      {
        id: gid("Refund", 31),
        createdAt: "2026-12-08T02:00:00Z",
        note: "Returned; refunded to store credit",
        totalRefundedSet: m("110.0"),
        refundLineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ lineItem: { id: gid("LineItem", 31) }, quantity: 1, restockType: "RETURN", location: { id: LOCATION_ID }, subtotalSet: m("110.0"), totalTaxSet: m("0.0") }] },
        refundShippingLines: { nodes: [] },
      },
    ],
    transactions: [txn(4, "SALE", "Bank Deposit", "110.0", "2026-12-05T03:00:00Z"), txn(5, "REFUND", "shopify_store_credit", "110.0", "2026-12-08T02:00:00Z")],
  }),
  order(4004, "2026-12-06T02:00:00Z", {
    updatedAt: "2026-12-09T02:00:00Z",
    displayFinancialStatus: "REFUNDED",
    subtotalPriceSet: m("30.0"),
    totalPriceSet: m("30.0"),
    totalRefundedSet: m("30.0"),
    currentTotalPriceSet: m("0.0"),
    lineItems: lines(giftCard(gid("LineItem", 41), "30.0", 0)),
    refunds: [
      {
        id: gid("Refund", 41),
        createdAt: "2026-12-09T02:00:00Z",
        note: "Gift card bought by mistake",
        totalRefundedSet: m("30.0"),
        refundLineItems: { pageInfo: { hasNextPage: false, endCursor: null }, nodes: [{ lineItem: { id: gid("LineItem", 41) }, quantity: 1, restockType: "NO_RESTOCK", location: null, subtotalSet: m("30.0"), totalTaxSet: m("0.0") }] },
        refundShippingLines: { nodes: [] },
      },
    ],
    returns: { nodes: [{ id: gid("Return", 41), name: "#4004-R1", status: "OPEN", exchangeLineItems: { nodes: [{ processedQuantity: 0 }] } }] },
    transactions: [txn(6, "SALE", "Bank Deposit", "30.0", "2026-12-06T03:00:00Z"), txn(7, "REFUND", "Bank Deposit", "30.0", "2026-12-09T02:00:00Z")],
  }),
  order(4005, "2026-12-07T02:00:00Z", {
    updatedAt: "2026-12-10T02:00:00Z",
    returnStatus: "RETURNED",
    subtotalPriceSet: m("110.0"),
    totalPriceSet: m("110.0"),
    currentTotalPriceSet: m("110.0"),
    lineItems: lines(kebaya(gid("LineItem", 51))),
    returns: { nodes: [{ id: gid("Return", 51), name: "#4005-R1", status: "CLOSED", exchangeLineItems: { nodes: [{ processedQuantity: 1 }] } }] },
    transactions: [txn(8, "SALE", "Bank Deposit", "110.0", "2026-12-07T03:00:00Z")],
  }),
];

const fake = new FakeShopifyClient({
  ShopInfo: () => SHOP,
  Products: () => ({ products: page([PRODUCT]) }),
  ProductById: () => ({ product: PRODUCT }),
  Variants: () => ({ productVariants: page(VARIANTS) }),
  Customers: () => ({ customers: page([CUSTOMER]) }),
  CustomerById: () => ({ customer: CUSTOMER }),
  Orders: () => ({ orders: page(ORDERS) }),
});

const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;
const byNumber = async (n: string) => (await db().select().from(schema.orders).where(eq(schema.orders.orderNumber, n)))[0];

beforeAll(async () => {
  await resetDatabase();
  setShopifyClientOverride(fake);
  await syncProducts({ trigger: "manual" });
  await syncCustomers({ trigger: "manual" });
  await syncOrders({ trigger: "manual" });
});
afterAll(async () => {
  setShopifyClientOverride(null);
  await closeDb();
});

describe("Shopify refunds, gift cards and store credit", () => {
  it("keeps a gift card sold out of product sales and order lines", async () => {
    const o = await byNumber("#4001");
    expect([o.grossSales, o.netSales, o.shippingIncome, o.giftCardSales, o.cogs]).toEqual(["110.00", "110.00", "8.00", "50.00", "60.00"]);
    const ls = await db().select().from(schema.orderLines).where(eq(schema.orderLines.orderId, o.id));
    expect(ls.map((l) => l.title)).toEqual(["Embroidered Nyonya Kebaya Top - Sage Green"]);
    expect((o.raw as { warnings: string[] }).warnings).toEqual([]);
  });

  it("splits a gift card refund out of returns", async () => {
    const o = await byNumber("#4004");
    expect([o.grossSales, o.giftCardSales]).toEqual(["0.00", "30.00"]);
    const [r] = await db().select().from(schema.orderRefunds).where(eq(schema.orderRefunds.orderId, o.id));
    expect([r.totalRefunded, r.returnsAmount, r.shippingRefunded, r.giftCardRefunded]).toEqual(["30.00", "0.00", "0.00", "30.00"]);
  });

  it("posts gift cards, gift card payments and store credit refunds to customer credits (2400)", async () => {
    const tb = await accountBalances(db(), { to: "2099-12-31" });
    expect(tb.reduce((a, r) => a + r.netSen, 0)).toBe(0);
    // 4001 sells a RM 50 card; 4002 spends it; 4003 refunds RM 110 to store credit; 4004 sells and refunds RM 30.
    expect(await bal("2400")).toBe(-110);
    expect(await bal("4000")).toBe(-440); // four kebayas, no gift cards
    expect(await bal("4010")).toBe(110); // the 4003 return only
    expect(await bal("4100")).toBe(-8);
    expect(await bal("5000")).toBe(180); // 4 × 60 sold − 60 restocked
    expect(await bal("1100")).toBe(0);
    expect(await bal("1020")).toBe(0); // no gift card or store credit money in gateway clearing
    expect(await bal("1010")).toBe(448); // 168 + 60 + 110 + 30 − 30 + 110; the store credit refund paid nothing out
  });

  it("posts the store credit refund to 2400, not to the bank", async () => {
    const rows = await db().execute<{ code: string; debit: string; credit: string }>(sql`
      SELECT a.code, SUM(l.debit) AS debit, SUM(l.credit) AS credit
      FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
      WHERE e.source_type = 'shopify_transaction' AND e.source_id = ${gid("OrderTransaction", 5)}
      GROUP BY a.code ORDER BY a.code`);
    expect(rows.rows.map((r) => [r.code, Number(r.debit), Number(r.credit)])).toEqual([
      ["1100", 110, 0],
      ["2400", 0, 110],
    ]);
  });

  it("flags a processed exchange on the order instead of guessing its postings", async () => {
    const o = await byNumber("#4005");
    const warnings = (o.raw as { warnings: string[] }).warnings;
    expect(warnings).toHaveLength(1);
    expect(warnings[0]).toMatch(/Exchange #4005-R1 \(1 item\) was processed in Shopify/);
    // An exchange that is not processed yet is not flagged.
    expect(((await byNumber("#4004")).raw as { warnings: string[] }).warnings).toEqual([]);
  });

  it("leaves receivables reconciled to Shopify, order by order", async () => {
    const r = await reconcileReceivables();
    expect(r.differences).toEqual([]);
    expect(r.status).toBe("nil");
  });

  it("is idempotent: re-syncing posts nothing new", async () => {
    const count = async () => (await db().select({ n: sql<number>`count(*)::int` }).from(schema.journalEntries))[0].n;
    const before = await count();
    await syncOrders({ trigger: "manual", full: true });
    expect(await count()).toBe(before);
    expect(await bal("2400")).toBe(-110);
  });
});
