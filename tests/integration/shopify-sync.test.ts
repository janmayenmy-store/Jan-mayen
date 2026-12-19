import { createHmac } from "node:crypto";
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { setShopifyClientOverride } from "@/lib/integrations/shopify/client";
import { syncCustomers, syncInventory, syncOrders, syncProducts } from "@/lib/integrations/shopify/sync";
import { gidFor, verifyShopifyHmac } from "@/lib/integrations/shopify/webhooks";
import { accountBalances } from "@/lib/services/ledger";
import { CUSTOMER, FakeShopifyClient, ITEM_S, ITEM_XS, ORDER_1001, ORDER_1002, PRODUCT, SHOP, VARIANTS, V_XS, levels, page } from "../fixtures/shopify";
import { resetDatabase } from "../helpers/db";
import { salesBreakdown, salesSeries, salesSummary } from "@/lib/services/analytics/sales";
import { balanceSheet, cashFlow, ledgerCoverage, profitAndLoss, trialBalance } from "@/lib/services/analytics/finance";
import { inventoryValuation, inventoryTurnover, lowStock, stockAgeing, stockMovers } from "@/lib/services/analytics/inventory";
import { bestAndSlowSellers, productInsights } from "@/lib/services/analytics/products";
import { customerOverview, segmentMix, topCustomers } from "@/lib/services/analytics/customers";
import { campaignPerformance, marketingSpend, socialReferredSales } from "@/lib/services/analytics/marketing";
import { bestPostingTimes, followerGrowth, socialSummary, topPosts } from "@/lib/services/analytics/social";
import { refreshCustomerMetrics } from "@/lib/services/crm";
import { generateReport } from "@/lib/services/reports/scheduled";
import { toCsv, toPdf, toXlsx } from "@/lib/export";
import { saveCredentials } from "@/lib/integrations/credentials";
import { askAssistant, getConversation, type AssistantEvent } from "@/lib/services/assistant/assistant";
import { toolsFor } from "@/lib/services/assistant/tools";

/** Scripted stand-in for the Anthropic SDK: each request pops the next canned response and records the request. */
const claude = vi.hoisted(() => ({ requests: [] as Record<string, unknown>[], responses: [] as Record<string, unknown>[] }));
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    beta = {
      messages: {
        stream: (params: Record<string, unknown>) => {
          claude.requests.push(structuredClone(params));
          const msg = claude.responses.shift();
          if (!msg) throw new Error("no scripted response left");
          return {
            on: (event: string, cb: (d: string) => void) => {
              if (event === "text") for (const b of msg.content as { type: string; text?: string }[]) if (b.type === "text") cb(b.text!);
            },
            finalMessage: async () => msg,
          };
        },
      },
    };
  },
}));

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

describe("Analytics over the synced records", () => {
  const dec = { start: "2026-12-01", end: "2026-12-31" };

  it("sales summary follows the documented definitions", async () => {
    const s = await salesSummary(dec);
    expect(s.orders).toBe(1); // #1001 cancelled before payment is excluded
    expect([s.grossSales, s.discounts, s.returns, s.netSales]).toEqual([220, 20, 100, 100]);
    expect(s.shippingIncome).toBe(10);
    expect([s.cogs, s.grossProfit]).toEqual([60, 40]);
    expect(s.aov).toBe(200);
    expect([s.units, s.unitsReturned, s.newCustomers]).toEqual([2, 1, 1]);
    expect(s.linesMissingCost).toBe(0);
    // Returns land in the period of the refund
    const beforeRefund = await salesSummary({ start: "2026-12-01", end: "2026-12-14" });
    expect([beforeRefund.netSales, beforeRefund.returns]).toEqual([200, 0]);
  });

  it("time series and breakdowns add up to the summary", async () => {
    const series = await salesSeries(dec, "day");
    expect(series).toHaveLength(31);
    expect(series.reduce((a, p) => a + p.netSales, 0)).toBe(100);
    for (const dim of ["product", "size", "color", "channel", "state", "customer", "utm_campaign", "discount_code", "collection"] as const) {
      const rows = await salesBreakdown(dec, dim);
      expect(rows.reduce((a, r) => a + r.netSales, 0), dim).toBe(100);
    }
    const bySize = await salesBreakdown(dec, "size");
    expect(bySize[0]).toMatchObject({ label: "XS", units: 2, unitsReturned: 1, grossProfit: 40 });
  });

  it("ledger statements agree with operational sales and balance", async () => {
    const pl = await profitAndLoss(dec);
    expect([pl.netSales, pl.totalCostOfSales, pl.grossProfit, pl.totalOtherIncome, pl.netProfit]).toEqual([100, 60, 40, 10, 50]);
    expect((await ledgerCoverage(dec)).unpostedOrders).toBe(0);
    const tb = await trialBalance("2026-12-31");
    expect(tb.balanced).toBe(true);
    const bs = await balanceSheet("2026-12-31");
    expect(bs.difference).toBe(0);
    const cf = await cashFlow(dec);
    expect(cf.operating + cf.totalInvesting + cf.totalFinancing).toBeCloseTo(cf.netChange, 2);
  });

  it("inventory, product, customer, marketing and social analytics run on real records", async () => {
    const val = await inventoryValuation();
    expect(val.onHand).toBe(7);
    expect(val.value).toBe(420); // 7 units × RM 60
    expect(await lowStock()).toBeInstanceOf(Array);
    const movers = await stockMovers(dec);
    expect(movers.find((m) => m.size === "XS")?.unitsSold).toBe(2);
    expect((await stockAgeing()).reduce((a, b) => a + b.units, 0)).toBe(7);
    await inventoryTurnover(dec);
    const insights = await productInsights(dec);
    expect(insights[0]).toMatchObject({ netSales: 100, onHand: 7 });
    expect((await bestAndSlowSellers(dec)).best).toHaveLength(1);

    await refreshCustomerMetrics();
    const [c] = await topCustomers();
    expect(c).toMatchObject({ orders: 1, netRevenue: 110 }); // 200 net + 10 shipping − 100 returned
    expect(["New", "One-time"]).toContain(c.segment);
    expect((await customerOverview(dec)).newCustomers).toBe(1);
    expect((await segmentMix()).length).toBeGreaterThan(0);

    const [camp] = await db()
      .insert(schema.campaigns)
      .values({ code: "RAYA26", name: "Raya 2026", startDate: "2026-12-01", endDate: "2026-12-31", utmCampaign: "Raya-2026", budget: "500" })
      .returning();
    const [perf] = await campaignPerformance({ ids: [camp.id] });
    expect(perf).toMatchObject({ attributedOrders: 1, attributedNetSales: 100, spend: 0, roas: null });
    await marketingSpend(dec);
    expect((await socialReferredSales(dec))[0]).toMatchObject({ source: "instagram", orders: 1 });

    expect((await socialSummary(dec)).totals.posts).toBe(0);
    await bestPostingTimes(dec);
    await topPosts(dec);
    await followerGrowth(dec);
  });
});

describe("Reports and exports", () => {
  it("generates a stored monthly report with sources and renders PDF, Excel and CSV", async () => {
    const { id, doc } = await generateReport("monthly", { start: "2026-12-01", end: "2026-12-31" });
    expect(doc.kpis.find((k) => k.label === "Net sales")?.value).toBe(100);
    expect(doc.meta.map((m) => m.label)).toContain("Sources");
    const [run] = await db().select().from(schema.reportRuns).where(eq(schema.reportRuns.id, id));
    expect(run.status).toBe("ready");
    // Re-running the same period updates the same row
    const again = await generateReport("monthly", { start: "2026-12-01", end: "2026-12-31" });
    expect(again.id).toBe(id);

    const pdf = await toPdf(doc);
    expect(pdf.subarray(0, 4).toString()).toBe("%PDF");
    const xlsx = await toXlsx(doc);
    expect(xlsx.subarray(0, 2).toString()).toBe("PK");
  });

  it("neutralises spreadsheet formulas in CSV exports", () => {
    const csv = toCsv({ name: "t", columns: [{ key: "a", label: "A" }, { key: "n", label: "N", format: "money" }], rows: [{ a: "=HYPERLINK(1)", n: -5 }] });
    expect(csv).toContain("'=HYPERLINK(1)");
    expect(csv).toContain(",-5");
  });
});

describe("AI business assistant", () => {
  const usage = { input_tokens: 10, output_tokens: 5, cache_creation_input_tokens: 0, cache_read_input_tokens: 0 };
  let userId: string;

  beforeAll(async () => {
    const [u] = await db().insert(schema.users).values({ email: "analyst@example.com", name: "Analyst", passwordHash: "x", role: "marketing_manager" }).returning();
    userId = u.id;
    await saveCredentials("anthropic", { apiKey: "test-key" }, {}, null);
  });

  it("offers only the tools the role may use", () => {
    const names = toolsFor("marketing_manager").map((t) => t.name);
    expect(names).toContain("get_campaign_performance");
    expect(names).not.toContain("get_financial_statement");
    expect(toolsFor("director").map((t) => t.name)).toContain("get_financial_statement");
  });

  it("answers from tool results, hides financials the role may not see, and stores a replayable history", async () => {
    claude.requests.length = 0;
    claude.responses.push(
      {
        model: "claude-opus-5-5",
        stop_reason: "tool_use",
        usage,
        content: [
          { type: "thinking", thinking: "", signature: "sig-1" },
          { type: "tool_use", id: "tu_1", name: "get_sales_summary", input: { start: "2026-12-01", end: "2026-12-31" } },
          { type: "tool_use", id: "tu_2", name: "get_financial_statement", input: { statement: "profit_and_loss", start: "2026-12-01", end: "2026-12-31" } },
        ],
      },
      { model: "claude-opus-5-5", stop_reason: "end_turn", usage, content: [{ type: "text", text: "Net sales in December 2026 were RM 100.00." }] },
    );
    const events: AssistantEvent[] = [];
    const res = await askAssistant({ userId, role: "marketing_manager", message: "How were sales in December?" }, (e) => events.push(e));

    expect(res.text).toBe("Net sales in December 2026 were RM 100.00.");
    expect(events.at(-1)?.type).toBe("done");
    // Request shape: adaptive thinking, server-side fallbacks, no forced tool choice.
    const first = claude.requests[0] as { thinking: { type: string }; fallbacks: string; betas: string[]; tool_choice: { type: string }; tools: { name: string }[] };
    expect(first.thinking.type).toBe("adaptive");
    expect(first.fallbacks).toBe("default");
    expect(first.betas).toContain("server-side-fallback-2026-07-01");
    expect(first.tool_choice.type).toBe("auto");
    expect(first.tools.map((t) => t.name)).not.toContain("get_financial_statement");

    // Both tool results go back in one user message; the forbidden tool returns an error, not data.
    const second = claude.requests[1] as { messages: { role: string; content: { type: string; tool_use_id?: string; content?: string; is_error?: boolean }[] }[] };
    const results = second.messages.at(-1)!.content;
    expect(results.map((r) => r.tool_use_id)).toEqual(["tu_1", "tu_2"]);
    const summary = JSON.parse(results[0].content!);
    expect(summary.period).toEqual({ start: "2026-12-01", end: "2026-12-31" });
    expect(summary.data.current.netSales).toBe(100);
    expect(summary.data.current.grossProfit).toBeUndefined(); // marketing role: no margin data
    expect(summary.sources.length).toBeGreaterThan(0);
    expect(results[1].is_error).toBe(true);

    const conv = await getConversation(userId, res.conversationId);
    expect(conv?.messages.map((m) => m.role)).toEqual(["user", "assistant"]);
    expect((conv?.messages[1].toolCalls as { name: string; ok: boolean }[]).map((t) => [t.name, t.ok])).toEqual([
      ["get_sales_summary", true],
      ["get_financial_statement", false],
    ]);

    // A follow-up replays the stored turn unchanged (thinking block and tool exchange included).
    claude.requests.length = 0;
    claude.responses.push({ model: "claude-opus-5-5", stop_reason: "end_turn", usage, content: [{ type: "text", text: "Yes." }] });
    await askAssistant({ userId, role: "marketing_manager", conversationId: res.conversationId, message: "Is that all orders?" }, () => {});
    const replay = (claude.requests[0] as { messages: { role: string; content: { type: string; signature?: string }[] }[] }).messages;
    expect(replay.map((m) => m.role)).toEqual(["user", "assistant", "user", "assistant", "user"]);
    expect(replay[1].content[0]).toMatchObject({ type: "thinking", signature: "sig-1" });
  });

  it("keeps only the question when the model declines", async () => {
    claude.responses.push({ model: "claude-opus-5-5", stop_reason: "refusal", usage, content: [{ type: "text", text: "partial" }] });
    const res = await askAssistant({ userId, role: "marketing_manager", message: "Something declined" }, () => {});
    expect(res.notice).toMatch(/declined/);
    const conv = await getConversation(userId, res.conversationId);
    expect(conv?.messages[1].text).not.toContain("partial");
  });
});

