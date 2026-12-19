import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncCustomers, syncInventory, syncOrders, syncProducts } from "@/lib/integrations/shopify/sync";
import { gidFor, verifyShopifyHmac } from "@/lib/integrations/shopify/webhooks";
import { accountBalances } from "@/lib/services/ledger";
import { CUSTOMER, FakeShopifyClient, ITEM_S, ITEM_XS, ORDER_1001, ORDER_1002, PRODUCT, SHOP, VARIANTS, V_XS, levels, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";

let currentLevels = levels({ [ITEM_XS]: 5, [ITEM_S]: 3 }, "2026-12-11T00:00:00Z");
let orders = [ORDER_1001, ORDER_1002];

const fake = new FakeShopifyClient({
  ShopInfo: () => SHOP,
  Products: () => ({ products: page([PRODUCT]) }),
  ProductById: () => ({ product: PRODUCT }),
  Variants: () => ({ productVariants: page(VARIANTS) }),
  Customers: () => ({ customers: page([CUSTOMER]) }),
  CustomerById: () => ({ customer: CUSTOMER }),
  Orders: () => ({ orders: page(orders) }),
  LocationLevels: () => ({ location: { inventoryLevels: page(currentLevels) } }),
});

const balance = async (code: string) => {
  const rows = await accountBalances(db(), { to: "2099-12-31", codes: [code] });
  return (rows[0]?.netSen ?? 0) / 100;
};
const xsOnHand = async () => {
  const [v] = await db().select({ id: schema.variants.id }).from(schema.variants).where(eq(schema.variants.shopifyId, V_XS));
  const [l] = await db().select().from(schema.stockLevels).where(eq(schema.stockLevels.variantId, v.id));
  return l.onHand;
};

beforeAll(async () => {
  await resetDatabase();
  setShopifyClientOverride(fake);
});
afterAll(async () => {
  setShopifyClientOverride(null);
  await closeDb();
});

describe("Shopify sync (fixtures in real API shape)", () => {
  it("imports products, variants with colour/size, collections and the Shopify location", async () => {
    await syncProducts({ trigger: "manual" });
    const products = await db().select().from(schema.products);
    expect(products).toHaveLength(1);
    expect(products[0].collectionName).toBe("Nyonya Kebaya");
    const variants = await db().select().from(schema.variants).orderBy(schema.variants.position);
    expect(variants.map((v) => [v.color, v.size, v.shopifyUnitCost])).toEqual([
      ["Sage Green", "XS", "60.0000"],
      ["Sage Green", "S", "60.0000"],
    ]);
    const wh = await db().select().from(schema.warehouses).where(eq(schema.warehouses.type, "shopify_location"));
    expect(wh).toHaveLength(1);
    // Re-running does not duplicate anything
    await syncProducts({ trigger: "manual", full: false });
    expect(await db().select().from(schema.variants)).toHaveLength(2);
  });

  it("records opening stock from Shopify on the first inventory sync", async () => {
    await syncInventory({ trigger: "manual" });
    expect(await xsOnHand()).toBe(5);
    const mv = await db().select().from(schema.stockMovements);
    expect(mv.map((m) => m.movementType).sort()).toEqual(["opening", "opening"]);
    const layers = await db().select().from(schema.costLayers);
    expect(layers.reduce((a, l) => a + l.quantityRemaining, 0)).toBe(8);
  });

  it("imports orders: excludes the cancelled-unpaid one, computes sales, COGS, refunds and attribution", async () => {
    await syncCustomers({ trigger: "manual" });
    await syncOrders({ trigger: "manual" });
    const [o1] = await db().select().from(schema.orders).where(eq(schema.orders.orderNumber, "#1001"));
    expect(o1.isExcluded).toBe(true);
    expect(o1.excludedReason).toMatch(/Cancelled before payment/);
    expect(o1.utmCampaign).toBe("raya-2026"); // parsed from the landing page query string

    const [o2] = await db().select().from(schema.orders).where(eq(schema.orders.orderNumber, "#1002"));
    expect(o2.isExcluded).toBe(false);
    expect([o2.grossSales, o2.discountAmount, o2.netSales, o2.shippingIncome, o2.cogs]).toEqual(["220.00", "20.00", "200.00", "8.00", "120.00"]);
    expect(o2.amountReceived).toBe("108.00");
    expect(o2.utmCampaign).toBe("raya-2026");
    expect(o2.discountCodes).toEqual(["RAYA20"]);
    const [refund] = await db().select().from(schema.orderRefunds).where(eq(schema.orderRefunds.orderId, o2.id));
    expect([refund.returnsAmount, refund.cogsReversed]).toEqual(["100.00", "60.00"]);

    // Fulfilment took 2 units off the shelf, the return put 1 back.
    expect(await xsOnHand()).toBe(4);
  });

  it("posts balanced ledger entries that reconcile to cash", async () => {
    const tb = await accountBalances(db(), { to: "2099-12-31" });
    expect(tb.reduce((a, r) => a + r.netSen, 0)).toBe(0);
    expect(await balance("4000")).toBe(-220); // gross sales (credit)
    expect(await balance("4020")).toBe(20); // discounts
    expect(await balance("4100")).toBe(-8); // shipping income
    expect(await balance("4010")).toBe(100); // returns
    expect(await balance("5000")).toBe(60); // COGS 120 − 60 reversed on restock
    expect(await balance("1100")).toBe(0); // receivable fully settled
    expect(await balance("1010")).toBe(108); // Bank Deposit gateway → bank: 208 in, 100 refunded
  });

  it("is idempotent: re-syncing creates no new entries or movements", async () => {
    const [{ je }] = await db().select({ je: sql<number>`count(*)::int` }).from(schema.journalEntries);
    const [{ mv }] = await db().select({ mv: sql<number>`count(*)::int` }).from(schema.stockMovements);
    await syncOrders({ trigger: "manual", full: true });
    const [{ je2 }] = await db().select({ je2: sql<number>`count(*)::int` }).from(schema.journalEntries);
    const [{ mv2 }] = await db().select({ mv2: sql<number>`count(*)::int` }).from(schema.stockMovements);
    expect(je2).toBe(je);
    expect(mv2).toBe(mv);
  });

  it("does not double count when Shopify's stock snapshot already reflects the synced sale and return", async () => {
    currentLevels = levels({ [ITEM_XS]: 4, [ITEM_S]: 3 }, "2026-12-15T06:00:00Z");
    await syncInventory({ trigger: "manual" });
    expect(await xsOnHand()).toBe(4);
    const syncMoves = await db().select().from(schema.stockMovements).where(eq(schema.stockMovements.movementType, "shopify_sync"));
    expect(syncMoves).toHaveLength(0);
  });

  it("books only the difference when an order changes after posting", async () => {
    orders = [
      ORDER_1001,
      {
        ...ORDER_1002,
        updatedAt: "2026-12-16T05:00:00Z",
        totalPriceSet: { shopMoney: { amount: "210.0" } },
        shippingLines: { nodes: [{ title: "Standard", code: "STD", originalPriceSet: { shopMoney: { amount: "10.0" } }, discountedPriceSet: { shopMoney: { amount: "10.0" } } }] },
      },
    ];
    await syncOrders({ trigger: "manual", full: true });
    expect(await balance("4100")).toBe(-10);
    expect(await balance("1100")).toBe(2); // the extra RM 2 is now receivable
    const adj = await db()
      .select()
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "shopify_order"), sql`${schema.journalEntries.sourceEvent} LIKE 'sale:adj:%'`));
    expect(adj).toHaveLength(1);
  });
});

describe("Shopify webhooks", () => {
  it("verifies HMAC signatures over the raw body", () => {
    const body = JSON.stringify({ id: 123 });
    const sig = createHmac("sha256", "s3cret").update(body).digest("base64");
    expect(verifyShopifyHmac(body, sig, "s3cret")).toBe(true);
    expect(verifyShopifyHmac(body + " ", sig, "s3cret")).toBe(false);
    expect(verifyShopifyHmac(body, sig, "other")).toBe(false);
    expect(verifyShopifyHmac(body, null, "s3cret")).toBe(false);
  });

  it("maps webhook payloads to the record to re-read", () => {
    expect(gidFor("orders/updated", { id: 5, admin_graphql_api_id: "gid://shopify/Order/5" })).toBe("gid://shopify/Order/5");
    expect(gidFor("refunds/create", { id: 9, order_id: 5, admin_graphql_api_id: "gid://shopify/Refund/9" })).toBe("gid://shopify/Order/5");
    expect(gidFor("inventory_levels/update", { inventory_item_id: 77, location_id: 1 })).toBe("gid://shopify/InventoryItem/77");
    expect(gidFor("products/delete", { id: 42 })).toBe("gid://shopify/Product/42");
  });
});
