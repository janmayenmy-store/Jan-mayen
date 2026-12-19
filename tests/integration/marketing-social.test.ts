import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { createExpense, parseDateAuto } from "@/lib/services/accounting";
import { campaignPerformance } from "@/lib/services/analytics/marketing";
import {
  campaignInput,
  campaignOrders,
  createCampaign,
  deleteCampaign,
  importTrafficCsv,
  periodAttribution,
  setPostCampaign,
  updateCampaign,
} from "@/lib/services/marketing";
import { importFollowersCsv, importPostsCsv, recordFollowerSnapshot } from "@/lib/services/social-import";
import { resetDatabase } from "../helpers/db";

let userId: string;
let campaignId: string;
let returningCustomer: string;
let newCustomer: string;

async function order(n: string, at: string, o: Partial<typeof schema.orders.$inferInsert> = {}) {
  const gross = Number(o.grossSales ?? 0);
  const disc = Number(o.discountAmount ?? 0);
  const [row] = await db()
    .insert(schema.orders)
    .values({ orderNumber: n, processedAt: new Date(at), netSales: String(gross - disc), subtotal: String(gross - disc), totalPrice: String(gross - disc), ...o })
    .returning({ id: schema.orders.id });
  return row.id;
}

beforeAll(async () => {
  await resetDatabase();
  const [u] = await db().insert(schema.users).values({ email: "marketer@example.com", name: "Marketer", role: "super_admin", passwordHash: "x" }).returning();
  userId = u.id;
  const [a] = await db().insert(schema.customers).values({ email: "returning@example.com", firstName: "Aina" }).returning();
  const [b] = await db().insert(schema.customers).values({ email: "new@example.com", firstName: "Badrul" }).returning();
  returningCustomer = a.id;
  newCustomer = b.id;

  // The returning customer bought before the campaign, so their campaign order does not count as a new customer.
  await order("#1000", "2026-10-01T10:00:00+08:00", { customerId: returningCustomer, grossSales: "50.00" });
  // UTM match (case-insensitive), new customer, partly refunded.
  const o1 = await order("#1001", "2026-11-03T10:00:00+08:00", { customerId: newCustomer, utmCampaign: "Nov-Sale", utmSource: "instagram", grossSales: "200.00", discountAmount: "20.00", cogs: "80.00" });
  await db().insert(schema.orderRefunds).values({ orderId: o1, refundedAt: new Date("2026-11-05T10:00:00+08:00"), returnsAmount: "30.00", totalRefunded: "30.00", cogsReversed: "12.00" });
  // Discount-code match inside the 7-day grace after the end date.
  await order("#1002", "2026-11-15T10:00:00+08:00", { customerId: returningCustomer, discountCodes: ["nov10"], grossSales: "100.00", discountAmount: "10.00", cogs: "40.00" });
  // UTM match, but after the grace period: not attributed.
  await order("#1003", "2026-11-20T10:00:00+08:00", { utmCampaign: "nov-sale", grossSales: "500.00" });
  // In the window but untracked: not attributed.
  await order("#1004", "2026-11-05T10:00:00+08:00", { grossSales: "300.00" });
  // Matching but excluded from reporting (test order): not attributed.
  await order("#1005", "2026-11-06T10:00:00+08:00", { utmCampaign: "nov-sale", grossSales: "900.00", isExcluded: true, excludedReason: "test" });
  // Tagged with an unknown UTM value: counted as tagged-but-unattributed.
  await order("#1006", "2026-11-07T10:00:00+08:00", { utmCampaign: "someone-elses", grossSales: "40.00" });
});
afterAll(closeDb);

describe("Campaign input", () => {
  it("normalises codes and UTM values and validates dates", () => {
    const v = campaignInput.parse({ code: "nov-26", name: "November", startDate: "2026-11-01", utmCampaign: "Nov-Sale", discountCodes: ["nov10", " NOV10 ", ""], channels: ["Instagram", "instagram"] });
    expect(v.code).toBe("NOV-26");
    expect(v.utmCampaign).toBe("nov-sale");
    expect(v.discountCodes).toEqual(["NOV10"]);
    expect(v.channels).toEqual(["instagram"]);
    expect(() => campaignInput.parse({ code: "X1", name: "Bad", startDate: "2026-11-10", endDate: "2026-11-01" })).toThrow(/end date/);
    expect(() => campaignInput.parse({ code: "X1", name: "Bad", startDate: "2026-11-01", utmCampaign: "nov sale" })).toThrow(/spaces/);
    expect(() => campaignInput.parse({ code: "bad code", name: "Bad", startDate: "2026-11-01" })).toThrow();
  });
});

describe("Campaign attribution", () => {
  it("attributes orders by UTM or discount code within the window plus grace, net of returns", async () => {
    const res = await createCampaign(userId, { code: "NOV26", name: "November sale", status: "completed", startDate: "2026-11-01", endDate: "2026-11-10", budget: 500, utmCampaign: "nov-sale", discountCodes: ["NOV10"] });
    campaignId = res.id;
    expect(res.message).toBe("Campaign created.");

    const c = { startDate: "2026-11-01", endDate: "2026-11-10", utmCampaign: "nov-sale", discountCodes: ["NOV10"] };
    const { total, rows } = await campaignOrders(c);
    expect(total).toBe(2);
    const byNumber = Object.fromEntries(rows.map((r) => [r.orderNumber, r]));
    expect(Object.keys(byNumber).sort()).toEqual(["#1001", "#1002"]);
    expect(byNumber["#1001"]).toMatchObject({ byUtm: true, matchedCodes: [], net: 150, grossProfit: 82, newCustomer: true, inGrace: false });
    expect(byNumber["#1002"]).toMatchObject({ byUtm: false, matchedCodes: ["NOV10"], net: 90, grossProfit: 50, newCustomer: false, inGrace: true });
  });

  it("uses the posted expense total (including non-recoverable tax) as spend; engagement never adds sales", async () => {
    const [cat] = await db().select().from(schema.expenseCategories).where(eq(schema.expenseCategories.name, "Advertising"));
    await createExpense(userId, { expenseDate: "2026-11-02", categoryId: cat.id, description: "Meta ads", amount: 100, taxAmount: 8, paymentMethod: "cash", campaignId });

    // A CSV post with large engagement, linked to the campaign.
    await importPostsCsv(userId, "date,network,channel,text,link,reach,likes,comments\n2026-11-02,instagram,janmayen.test,Launch,https://social.example.com/p/1,90000,5000,700\n");
    const [post] = await db().select({ id: schema.socialPosts.id }).from(schema.socialPosts).where(eq(schema.socialPosts.externalLink, "https://social.example.com/p/1"));
    await setPostCampaign(userId, post.id, campaignId);

    const [p] = await campaignPerformance({ ids: [campaignId] });
    expect(p.spend).toBe(108);
    expect(p.attributedOrders).toBe(2);
    expect(p.attributedNetSales).toBe(240);
    expect(p.attributedGrossProfit).toBe(132);
    expect(p.newCustomers).toBe(1);
    expect(p.roas).toBeCloseTo(240 / 108, 6);
    expect(p.cpa).toBe(54);
    expect(p.engagements).toBe(5700);
    expect(p.posts).toBe(1);
  });

  it("splits period sales into attributed, tagged-without-campaign and untracked", async () => {
    const a = await periodAttribution({ start: "2026-11-01", end: "2026-11-30" });
    // #1001 150 + #1002 90 + #1003 500 + #1004 300 + #1006 40; #1005 is excluded from reporting.
    expect(a).toEqual({
      orders: 5,
      net: 1080,
      attributedOrders: 2,
      attributedNet: 240,
      // #1003 (after the grace period) and #1006 (unknown UTM) carry tags but no campaign claims them.
      taggedOrders: 2,
      taggedNet: 540,
      untrackedOrders: 1,
      untrackedNet: 300,
    });
  });

  it("warns when another campaign shares a code over overlapping dates, not otherwise", async () => {
    const overlapping = await createCampaign(userId, { code: "FLASH", name: "Flash", startDate: "2026-11-08", endDate: "2026-11-12", discountCodes: ["nov10"] });
    expect(overlapping.message).toMatch(/NOV10/);
    expect(overlapping.message).toMatch(/NOV26/);
    const later = await createCampaign(userId, { code: "NOV27", name: "Next November", startDate: "2027-11-01", endDate: "2027-11-10", discountCodes: ["NOV10"] });
    expect(later.message).toBe("Campaign created.");
    const moved = await updateCampaign(userId, later.id, { code: "NOV27", name: "Next November", startDate: "2026-11-09", endDate: "2026-11-11", discountCodes: ["NOV10"] });
    expect(moved.message).toMatch(/Shares NOV10/);
    await deleteCampaign(userId, later.id);
    await deleteCampaign(userId, overlapping.id);
  });

  it("refuses to delete a campaign with spend", async () => {
    await expect(deleteCampaign(userId, campaignId)).rejects.toThrow(/Cancelled/);
    const [still] = await db().select({ id: schema.campaigns.id }).from(schema.campaigns).where(eq(schema.campaigns.id, campaignId));
    expect(still).toBeTruthy();
  });

  it("imports sessions by CSV with per-row date formats and rejects fractions", async () => {
    const res = await importTrafficCsv(userId, campaignId, "Day,Sessions\n2026-11-02,100\n03/11/2026,50\nbad,1\n2026-11-04,2.5\n");
    expect(res.imported).toBe(2);
    expect(res.skipped.map((s) => s.row)).toEqual([4, 5]);
    // Re-importing a day replaces it rather than adding to it.
    await importTrafficCsv(userId, campaignId, "date,sessions\n2026-11-02,120\n");
    const [p] = await campaignPerformance({ ids: [campaignId] });
    expect(p.sessions).toBe(170);
    expect(p.conversionRate).toBeCloseTo(2 / 170, 6);
  });
});

describe("Social CSV imports", () => {
  it("reads dates whatever their format, day-first for slashes", () => {
    expect(parseDateAuto("2026-12-18")).toBe("2026-12-18");
    expect(parseDateAuto("2026-12-18 09:30")).toBe("2026-12-18");
    expect(parseDateAuto("03/04/2026")).toBe("2026-04-03");
    expect(parseDateAuto("18-12-2026")).toBe("2026-12-18");
    expect(parseDateAuto("9 Dec 2026")).toBe("2026-12-09");
    expect(parseDateAuto("31/02/2026")).toBeNull();
    expect(parseDateAuto("notadate")).toBeNull();
  });

  it("re-importing the same post file updates rather than duplicates", async () => {
    const file = "date,network,channel,text,link,reach,likes\n2026-12-01,threads,JAN MAYEN Threads,No link here,,300,20\n2026-12-01,instagram,janmayen.test,Linked,https://social.example.com/p/2,1000,50\n";
    const first = await importPostsCsv(userId, file);
    expect(first).toMatchObject({ created: 2, updated: 0 });
    const again = await importPostsCsv(userId, file.replace("300,20", "320,25"));
    expect(again).toMatchObject({ created: 0, updated: 2 });
    const [{ n }] = (await db().execute(sql`SELECT COUNT(*)::int AS n FROM social_posts WHERE text = 'No link here'`)).rows as { n: number }[];
    expect(n).toBe(1);
    const [p] = await db().select({ reach: schema.socialPosts.reach, likes: schema.socialPosts.likes }).from(schema.socialPosts).where(eq(schema.socialPosts.text, "No link here"));
    expect(p).toEqual({ reach: 320, likes: 25 });
  });

  it("imports follower counts, skipping bad rows, and refuses unknown channels", async () => {
    const res = await importFollowersCsv(userId, "channel,network,date,followers\njanmayen.test,instagram,2026-12-18,12901\nJAN MAYEN Threads,threads,18/12/2026,880\nx,instagram,notadate,5\n");
    expect(res.imported).toBe(2);
    expect(res.skipped).toEqual([{ row: 4, error: "Invalid date or follower count" }]);
    await expect(recordFollowerSnapshot(userId, { channelId: "00000000-0000-0000-0000-000000000000", date: "2026-12-18", followers: 1 })).rejects.toThrow(/channel was not found/);
  });
});
