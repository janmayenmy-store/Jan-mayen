/**
 * SST-02 return: taxable periods as MySST sets them, the form's formulas, and the figures the ERP fills from
 * Shopify orders (values by rate, tax refunded as credit notes), with orders it cannot place listed for review.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { saveSettings } from "@/lib/settings";
import { NO_ENTRIES, periodContaining, recentPeriods, sst02Totals, yearEndMonth } from "@/lib/sst/sst02";
import { sst02Doc, sst02Figures, sstRegistration } from "@/lib/services/sst-return";
import { resetDatabase } from "../helpers/db";

const at = (date: string) => new Date(`${date}T04:00:00Z`); // midday in Kuala Lumpur

type Line = { net: number; tax: number };
async function order(no: string, date: string, lines: Line[], taxLines: { title: string; rate: number | null; amount: number }[], opts: { shipping?: number; shippingTax?: number; excluded?: boolean } = {}) {
  const lineTax = lines.reduce((a, l) => a + l.tax, 0);
  const net = lines.reduce((a, l) => a + l.net, 0);
  const [o] = await db()
    .insert(schema.orders)
    .values({
      orderNumber: no,
      processedAt: at(date),
      subtotal: String(net),
      netSales: String(net),
      grossSales: String(net),
      shippingIncome: String(opts.shipping ?? 0),
      totalShipping: String(opts.shipping ?? 0),
      totalTax: String(lineTax + (opts.shippingTax ?? 0)),
      totalPrice: String(net + lineTax + (opts.shipping ?? 0) + (opts.shippingTax ?? 0)),
      currentTotal: String(net + lineTax + (opts.shipping ?? 0) + (opts.shippingTax ?? 0)),
      isExcluded: opts.excluded ?? false,
    })
    .returning();
  await db()
    .insert(schema.orderLines)
    .values(lines.map((l, i) => ({ orderId: o.id, title: `Item ${i + 1}`, quantity: 1, currentQuantity: 1, unitPrice: String(l.net), grossAmount: String(l.net), netAmount: String(l.net), taxAmount: String(l.tax) })));
  if (taxLines.length) await db().insert(schema.orderTaxLines).values(taxLines.map((t) => ({ orderId: o.id, title: t.title, rate: t.rate === null ? null : String(t.rate), amount: String(t.amount) })));
  return o.id;
}

describe("taxable periods", () => {
  it("ends periods in the financial year-end month's parity, as on MySST's table for registration on 1 September 2018", () => {
    expect(yearEndMonth(1)).toBe(12);
    expect(yearEndMonth(12)).toBe(11);
    expect(yearEndMonth(7)).toBe(6);
    // Financial year ending in an odd month (November): first period is September only.
    const odd = (d: string) => periodContaining(d, 12, "2018-09-01");
    expect(odd("2018-09-10")).toEqual({ start: "2018-09-01", end: "2018-09-30", due: "2018-10-31", first: true });
    expect(odd("2018-11-30")).toEqual({ start: "2018-10-01", end: "2018-11-30", due: "2018-12-31", first: false });
    expect(odd("2019-01-15")).toMatchObject({ start: "2018-12-01", end: "2019-01-31", due: "2019-02-28" });
    expect(odd("2019-02-01")).toMatchObject({ start: "2019-02-01", end: "2019-03-31", due: "2019-04-30" });
    // Financial year ending in an even month (December): first period is September and October.
    const even = (d: string) => periodContaining(d, 1, "2018-09-01");
    expect(even("2018-09-01")).toEqual({ start: "2018-09-01", end: "2018-10-31", due: "2018-11-30", first: false });
    expect(even("2018-12-31")).toMatchObject({ start: "2018-11-01", end: "2018-12-31", due: "2019-01-31" });
    expect(even("2019-02-28")).toMatchObject({ start: "2019-01-01", end: "2019-02-28", due: "2019-03-31" });
    expect(even("2018-08-31")).toBeNull();
  });

  it("starts the first period on the registration date and lists none before it", () => {
    expect(periodContaining("2026-04-02", 1, "2026-03-15")).toEqual({ start: "2026-03-15", end: "2026-04-30", due: "2026-05-31", first: true });
    const list = recentPeriods("2026-12-24", 1, "2026-03-15");
    expect(list.map((p) => `${p.start}..${p.end}`)).toEqual(["2026-11-01..2026-12-31", "2026-09-01..2026-10-31", "2026-07-01..2026-08-31", "2026-05-01..2026-06-30", "2026-03-15..2026-04-30"]);
    expect(recentPeriods("2026-12-24", 1, null, 3).map((p) => p.end)).toEqual(["2026-12-31", "2026-10-31", "2026-08-31"]);
  });
});

describe("the form's formulas", () => {
  it("computes items 11 to 16 as printed, leaving 13(d) out of item 14", () => {
    const t = sst02Totals(
      { kind: "sales_tax", rates: [{ item: "11a", rate: 0.05, value: 1000, taxCharged: 49.98, orders: 3 }, { item: "11b", rate: 0.1, value: 2000.05, taxCharged: 200, orders: 4 }], creditNoteTax: 10 },
      { ...NO_ENTRIES, salesTaxDeduction: 20, badDebtRelief: 5, penaltyPct: 10 },
    );
    expect(t.item11.map((x) => [x.item, x.base, x.tax])).toEqual([["11a", 1000, 50], ["11b", 2000.05, 200.01]]);
    expect(t.item12).toBe(250.01);
    expect(t.item13).toEqual({ a: 10, b: 20, c: 0, d: 5, A: 0 });
    expect(t.item14).toBe(220.01);
    expect(t.item15).toEqual({ pct: 10, amount: 22 });
    expect(t.item16).toBe(242.01);
  });

  it("adds Group H cards at RM 25 each on a service tax return, and uses an entered 13(a) over the ERP figure", () => {
    const t = sst02Totals({ kind: "service_tax", rates: [{ item: "11d", rate: 0.08, value: 500, taxCharged: 40, orders: 1 }], creditNoteTax: 8 }, { ...NO_ENTRIES, cards: 3, creditNoteTax: 0 });
    expect(t.item11.map((x) => [x.item, x.tax])).toEqual([["11c", 0], ["11d", 40], ["11e", 75]]);
    expect(t.item12).toBe(115);
    expect(t.item13.a).toBe(0);
    expect(t.item16).toBe(115);
  });
});

describe("figures from Shopify orders", () => {
  const period = { start: "2026-11-01", end: "2026-12-31" };
  let a: string;
  let d: string;
  let e: string;

  beforeAll(async () => {
    await resetDatabase();
    await saveSettings("company", { legalName: "JAN MAYEN WORKS PLT", sstNo: "W10-1808-31000001" }, null);
    await saveSettings("accounting", { financialYearStartMonth: 1, sstRegistered: true, sstRegisteredFor: "both", sstRegisteredFrom: "2026-01-01" }, null);
    a = await order("#5001", "2026-11-03", [{ net: 100, tax: 10 }, { net: 50, tax: 0 }], [{ title: "SST", rate: 0.1, amount: 10 }], { shipping: 10 });
    await order("#5002", "2026-11-20", [{ net: 200, tax: 20 }], [{ title: "SST", rate: 0.1, amount: 21 }], { shipping: 10, shippingTax: 1 });
    await order("#5003", "2026-12-02", [{ net: 40, tax: 2 }], [{ title: "SST 5%", rate: 0.05, amount: 2 }]);
    d = await order("#5004", "2026-12-05", [{ net: 100, tax: 8 }], [{ title: "Service tax", rate: 0.08, amount: 8 }]);
    e = await order("#5005", "2026-12-06", [{ net: 60, tax: 3 }, { net: 30, tax: 3 }], [{ title: "SST 5%", rate: 0.05, amount: 3 }, { title: "SST", rate: 0.1, amount: 3 }]);
    await order("#5006", "2026-12-07", [{ net: 100, tax: 7 }], [{ title: "Other", rate: 0.07, amount: 7 }]);
    await order("#5007", "2026-12-08", [{ net: 999, tax: 99.9 }], [{ title: "SST", rate: 0.1, amount: 99.9 }], { excluded: true });
    await order("#5008", "2026-10-31", [{ net: 500, tax: 50 }], [{ title: "SST", rate: 0.1, amount: 50 }]);
    await order("#5009", "2026-12-09", [{ net: 80, tax: 0 }], []);
    await db()
      .insert(schema.orderRefunds)
      .values([
        { orderId: a, refundedAt: at("2026-12-10"), totalRefunded: "55", returnsAmount: "50", taxRefunded: "5" },
        { orderId: d, refundedAt: at("2026-12-11"), totalRefunded: "108", returnsAmount: "100", taxRefunded: "8" },
        { orderId: e, refundedAt: at("2026-12-12"), totalRefunded: "33", returnsAmount: "30", taxRefunded: "3" },
        { orderId: a, refundedAt: at("2027-01-02"), totalRefunded: "11", returnsAmount: "10", taxRefunded: "1" },
      ]);
  });
  afterAll(closeDb);

  it("lists the taxable periods since registration", async () => {
    const reg = await sstRegistration("2026-12-24");
    expect(reg.kinds).toEqual(["sales_tax", "service_tax"]);
    expect(reg.periods[0]).toEqual({ start: "2026-11-01", end: "2026-12-31", due: "2027-01-31", first: false });
    expect(reg.periods.at(-1)).toMatchObject({ start: "2026-01-01", end: "2026-02-28" });
  });

  it("fills item 11 from the value each rate was charged on, with shipping only where it was taxed", async () => {
    const r = await sst02Figures("sales_tax", period);
    expect(r).toMatchObject({ due: "2027-01-31", sstNo: "W10-1808-31000001", name: "JAN MAYEN WORKS PLT" });
    expect(r.figures.rates).toEqual([
      { item: "11a", rate: 0.05, value: 40, taxCharged: 2, orders: 1 },
      { item: "11b", rate: 0.1, value: 310, taxCharged: 31, orders: 2 },
    ]);
    expect(r.figures.creditNoteTax).toBe(5);
    expect(r.b1).toEqual([
      { description: "SST", rate: 0.1, value: 310, orders: 2 },
      { description: "SST 5%", rate: 0.05, value: 40, orders: 1 },
    ]);
    // #5004 is service tax (its own return); #5005 and #5006 cannot be placed on one line of the form.
    expect(r.review.map((x) => [x.orderNumber, x.reason])).toEqual([
      ["#5005", expect.stringMatching(/more than one rate \(5%, 10%\)/)],
      ["#5006", "Rate 7% is not on the SST-02 form"],
    ]);
    const t = sst02Totals(r.figures, NO_ENTRIES);
    expect([t.item12, t.item14, t.item16]).toEqual([33, 28, 28]);
  });

  it("fills the service tax return separately", async () => {
    const r = await sst02Figures("service_tax", period);
    expect(r.figures.rates).toEqual([
      { item: "11c", rate: 0.06, value: 0, taxCharged: 0, orders: 0 },
      { item: "11d", rate: 0.08, value: 100, taxCharged: 8, orders: 1 },
    ]);
    expect(r.figures.creditNoteTax).toBe(8);
  });

  it("refuses a period that is not a taxable period, and a tax the business is not registered for", async () => {
    await expect(sst02Figures("sales_tax", { start: "2026-10-01", end: "2026-11-30" })).rejects.toThrow(/not a taxable period/);
    await saveSettings("accounting", { financialYearStartMonth: 1, sstRegistered: true, sstRegisteredFor: "sales_tax", sstRegisteredFrom: "2026-01-01" }, null);
    await expect(sst02Figures("service_tax", period)).rejects.toThrow(/not registered for service tax/);
    const r = await sst02Figures("sales_tax", period);
    expect(r.review.map((x) => x.reason)).toContain("Charged 8% service tax, which the business is not registered for");
    await saveSettings("accounting", { financialYearStartMonth: 1, sstRegistered: false }, null);
    await expect(sst02Figures("sales_tax", period)).rejects.toThrow(/not marked as SST-registered/);
    await saveSettings("accounting", { financialYearStartMonth: 1, sstRegistered: true, sstRegisteredFor: "both", sstRegisteredFrom: "2026-01-01" }, null);
  });

  it("lays the return out by the form's items, with entries and what the ERP does not fill", async () => {
    const r = await sst02Figures("sales_tax", period);
    const doc = sst02Doc(r, { ...NO_ENTRIES, salesTaxDeduction: 3, penaltyPct: 10 });
    expect(doc.title).toBe("SST-02 Sales tax Return");
    expect(doc.meta.find((m) => m.label.startsWith("4)"))?.value).toBe("31 Jan 2027");
    const b2 = doc.sheets.find((s) => s.name === "Part B2")!.rows;
    const amount = (item: string) => b2.find((x) => x.item === item)?.amount;
    expect([amount("11(a)"), amount("11(b)"), amount("12"), amount("13(a)"), amount("13(b)"), amount("14"), amount("15"), amount("16")]).toEqual([2, 31, 33, 5, 3, 25, 2.5, 27.5]);
    expect(doc.sheets.map((s) => s.name)).toEqual(["Part B2", "Part B1", "Orders to review", "Not filled by the ERP"]);
    expect(doc.sheets.find((s) => s.name === "Part B1")!.rows.at(-1)).toMatchObject({ description: "Total", value: 350 });
  });
});
