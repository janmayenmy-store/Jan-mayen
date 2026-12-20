/**
 * Phase 1c: the exchange-rate table and the month-end revaluation of foreign-currency payables.
 *
 *   Rates are entered or imported (all-or-nothing), never in the future, never for MYR.
 *   Revaluation restates what was open at the month end (payments and credit used later do not count) at the
 *   closing rate, posts the change per supplier against 4930 and reverses it the next day, so payables keep
 *   their booked ringgit and the reconciliation stays nil. Missing or stale rates, future months, a second run
 *   and locked periods are refused; a run can be cancelled and posted again.
 */
import { and, eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { saveSettings } from "@/lib/settings";
import { accountBalances } from "@/lib/services/ledger";
import { createManualJournal } from "@/lib/services/accounting";
import { allocateSupplierPayment, createSupplierInvoice, createSupplierPayment, postSupplierInvoice } from "@/lib/services/purchasing";
import { createSupplierCreditNote, postSupplierCreditNote } from "@/lib/services/supplier-credits";
import { cancelRevaluation, deleteRate, importRates, latestRates, postRevaluation, previewRevaluation, rateOn, saveRate } from "@/lib/services/fx";
import { reconcileAll } from "@/lib/services/reconciliation";
import { resetDatabase } from "../helpers/db";

let userId: string;
let usdSupplierId: string;
let eurSupplierId: string;
let bankAccountId: string;
const ids: Record<string, string> = {};

/** Net debit − credit in ringgit, up to a date. */
const bal = async (code: string, to = "2099-12-31") => ((await accountBalances(db(), { to, codes: [code] }))[0]?.netSen ?? 0) / 100;
const supplierBal = async (supplierId: string, to: string) => {
  const r = await db().execute<{ net: string | null }>(sql`
    SELECT SUM(l.debit - l.credit) AS net FROM journal_lines l JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
    WHERE a.code = '2000' AND l.supplier_id = ${supplierId} AND e.status = 'posted' AND e.entry_date <= ${to}`);
  return Number(r.rows[0]?.net ?? 0);
};

async function expectNil() {
  const r = await reconcileAll();
  expect([r.receivables, r.payables, r.inventory, r.assetCost, r.assetDepreciation].map((x) => x.differenceSen || 0)).toEqual([0, 0, 0, 0, 0]);
}

async function invoice(supplierId: string, no: string, date: string, currency: string, rate: number, amount: number) {
  const inv = await createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: no, invoiceDate: date, currency, exchangeRate: rate, lines: [{ description: "Lace", accountCode: "6990", quantity: 1, unitPrice: amount }] });
  await postSupplierInvoice(inv.id, userId);
  return inv.id;
}

beforeAll(async () => {
  await resetDatabase();
  const [u] = await db().insert(schema.users).values({ email: "p1c@example.com", name: "P1c", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  const [us] = await db().insert(schema.suppliers).values({ code: "USD1", name: "Example Fabrics Co.", currency: "USD", paymentTermsDays: 30 }).returning();
  usdSupplierId = us.id;
  const [eu] = await db().insert(schema.suppliers).values({ code: "EUR1", name: "Example Trims GmbH", currency: "EUR", paymentTermsDays: 30 }).returning();
  eurSupplierId = eu.id;
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
  await createManualJournal(userId, { date: "2026-11-01", description: "Partners' capital", lines: [{ accountCode: "1010", debit: 20000 }, { accountCode: "3000", credit: 20000 }] });
});
afterAll(async () => {
  await saveSettings("accounting", { lockDate: "" }, userId);
  await closeDb();
});

describe("the exchange-rate table", () => {
  it("keeps ringgit per unit by currency and date, refusing MYR, future dates and non-positive rates", async () => {
    await expect(saveRate(userId, { currency: "MYR", rateDate: "2026-11-02", rate: 1 })).rejects.toThrow(/MYR needs none/);
    await expect(saveRate(userId, { currency: "USD", rateDate: "2099-01-01", rate: 4.5 })).rejects.toThrow(/future/);
    await expect(saveRate(userId, { currency: "USD", rateDate: "2026-11-02", rate: 0 })).rejects.toThrow(/more than zero/);
    await expect(saveRate(userId, { currency: "US", rateDate: "2026-11-02", rate: 4.5 })).rejects.toThrow(/three-letter/);
    const first = await saveRate(userId, { currency: "usd", rateDate: "2026-11-02", rate: 4.71 });
    expect([first.row.currency, first.replaced]).toEqual(["USD", false]);
    const again = await saveRate(userId, { currency: "USD", rateDate: "2026-11-02", rate: 4.72 });
    expect([again.replaced, Number(again.row.rate)]).toEqual([true, 4.72]);
  });

  it("imports a CSV all-or-nothing, replacing rates already held", async () => {
    await expect(importRates(userId, "currency,date,rate\nUSD,2026-11-03,4.70\nUSD,2026-11-04,abc\n")).rejects.toThrow(/Nothing was imported.*row 3/);
    expect(await rateOn(db(), "USD", "2026-11-03")).toMatchObject({ rateDate: "2026-11-02" });
    await expect(importRates(userId, "ccy;when;x\nUSD;2026-11-03;4.7")).rejects.toThrow(/columns currency, date and rate/);
    await expect(importRates(userId, "currency,date,rate\nUSD,2026-11-03,4.70\nusd,2026-11-03,4.71\n")).rejects.toThrow(/appears twice/);
    const r = await importRates(userId, "\uFEFFCurrency,Date,Rate\nUSD,2026-11-02,4.73\nUSD,2026-11-03,4.70\nEUR,2026-11-03,5.0125\n");
    expect(r).toMatchObject({ saved: 3, replaced: 1, currencies: ["EUR", "USD"] });
    expect((await rateOn(db(), "USD", "2026-11-02"))?.rate).toBe(4.73);
    expect((await rateOn(db(), "EUR", "2026-11-30"))?.rate).toBe(5.0125);
    await deleteRate(userId, (await db().select().from(schema.exchangeRates).where(eq(schema.exchangeRates.currency, "EUR")))[0].id);
    expect(await rateOn(db(), "EUR", "2026-11-30")).toBeNull();
  });

  it("looks up the latest rate on or before a date and flags one older than a week", async () => {
    expect(await rateOn(db(), "USD", "2026-11-03")).toEqual({ rate: 4.7, rateDate: "2026-11-03", stale: false });
    expect((await rateOn(db(), "USD", "2026-11-30"))?.stale).toBe(true);
    expect(await rateOn(db(), "USD", "2026-11-01")).toBeNull();
    expect((await latestRates("2026-11-30")).USD).toEqual({ rate: 4.7, rateDate: "2026-11-03" });
  });
});

describe("month-end revaluation of foreign-currency payables", () => {
  beforeAll(async () => {
    // USD 100 at 4.70: fully open at 30 Nov (a part payment on 2 Dec does not count).
    ids.a = await invoice(usdSupplierId, "INV-A", "2026-11-10", "USD", 4.7, 100);
    // USD 200 at 4.60, half paid on 25 Nov: USD 100 (RM 460 booked) open.
    ids.b = await invoice(usdSupplierId, "INV-B", "2026-11-20", "USD", 4.6, 200);
    await createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-11-25", bankAccountId, amount: 460, allocations: [{ supplierInvoiceId: ids.b, amount: 460 }] });
    // Dated after the month end: not revalued.
    ids.c = await invoice(usdSupplierId, "INV-C", "2026-12-05", "USD", 4.4, 50);
    // Unused credit of USD 20 at 4.65 (RM 93).
    const cn = await createSupplierCreditNote(userId, { supplierId: usdSupplierId, supplierCreditNoteNo: "CR-1", creditDate: "2026-11-15", exchangeRate: 4.65, lines: [{ description: "Rebate", accountCode: "6990", quantity: 1, unitPrice: 20 }] });
    await postSupplierCreditNote(cn.id, userId);
    ids.cn = cn.id;
    // EUR 50 at 5.00.
    ids.e = await invoice(eurSupplierId, "INV-E", "2026-11-12", "EUR", 5, 50);
    // Paid after the month end.
    await createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-02", bankAccountId, amount: 200, allocations: [{ supplierInvoiceId: ids.a, amount: 200 }] });
  });

  it("refuses a month that has not ended, and currencies without a recent closing rate", async () => {
    await expect(postRevaluation(userId, "2099-01")).rejects.toThrow(/has not ended/);
    await expect(postRevaluation(userId, "2026-13")).rejects.toThrow(/Choose the month/);
    // USD's latest rate (3 Nov) is more than a week before 30 Nov; EUR has none.
    await expect(postRevaluation(userId, "2026-11")).rejects.toThrow(/No closing rate for EUR, USD \(latest held is 2026-11-03\)/);
    await saveRate(userId, { currency: "USD", rateDate: "2026-11-28", rate: 4.5 });
    await expect(postRevaluation(userId, "2026-11")).rejects.toThrow(/No closing rate for EUR within 7 days/);
    expect(await db().select().from(schema.fxRevaluations)).toHaveLength(0);
  });

  it("previews what was open at the month end at the closing rates", async () => {
    await saveRate(userId, { currency: "EUR", rateDate: "2026-11-27", rate: 5.1 });
    const p = await previewRevaluation("2026-11");
    const byDoc = Object.fromEntries(p.lines.map((l) => [l.documentNo.split(" ")[0], [l.openForeign, l.bookedSen / 100, l.revaluedSen / 100, l.payableChangeSen / 100]]));
    expect(byDoc).toEqual({
      "INV-A": [100, 470, 450, -20],
      "INV-B": [100, 460, 450, -10],
      "CR-1": [20, 93, 90, 3], // the credit is worth less in ringgit, so the payable goes up
      "INV-E": [50, 250, 255, 5],
    });
    expect([p.payableChangeSen, p.gainSen, p.missing, p.periodEnd, p.reversalDate]).toEqual([-2200, 2200, [], "2026-11-30", "2026-12-01"]);
  });

  it("posts the change per supplier against 4930 on the month end and reverses it the next day", async () => {
    const usdBefore = await supplierBal(usdSupplierId, "2026-11-30");
    const eurBefore = await supplierBal(eurSupplierId, "2026-11-30");
    const r = await postRevaluation(userId, "2026-11");
    expect([r.gain, r.documents, r.periodEnd]).toEqual(["22.00", 4, "2026-11-30"]);
    // At 30 Nov: USD payables down RM 27, EUR up RM 5, net unrealised gain RM 22.
    expect((await supplierBal(usdSupplierId, "2026-11-30")) - usdBefore).toBeCloseTo(27);
    expect((await supplierBal(eurSupplierId, "2026-11-30")) - eurBefore).toBeCloseTo(-5);
    expect(await bal("4930", "2026-11-30")).toBe(-22);
    // From 1 Dec the documents' booked ringgit is back.
    expect(await bal("4930", "2026-12-01")).toBe(0);
    expect(await supplierBal(usdSupplierId, "2026-12-01")).toBeCloseTo(usdBefore);
    const entries = await db().select().from(schema.journalEntries).where(and(eq(schema.journalEntries.sourceType, "fx_revaluation"), eq(schema.journalEntries.sourceId, r.id)));
    expect(entries.map((e) => [e.sourceEvent, e.entryDate]).sort()).toEqual([["main", "2026-11-30"], ["reverse", "2026-12-01"]]);
    // Documents keep the ringgit they were booked at.
    const [a] = await db().select().from(schema.supplierInvoices).where(eq(schema.supplierInvoices.id, ids.a));
    expect([a.totalMyr, a.amountPaidMyr]).toEqual(["470.00", "200.00"]);
    await expectNil();
  });

  it("refuses a second run for the same month", async () => {
    await expect(postRevaluation(userId, "2026-11")).rejects.toThrow(/already revalued/);
  });

  it("settling an invoice later still realises the full difference against its booked ringgit", async () => {
    const pay = await createSupplierPayment(userId, { supplierId: usdSupplierId, paymentDate: "2026-12-10", bankAccountId, amount: 260, allocations: [] });
    const before = await bal("4910");
    await allocateSupplierPayment(userId, pay.id, [{ supplierInvoiceId: ids.a, amount: 260, settle: true }]);
    // RM 270 booked still open on INV-A, settled with RM 260: RM 10 realised gain.
    expect((await bal("4910")) - before).toBe(-10);
    await expectNil();
  });

  it("can be cancelled while the period is open, and then posted again", async () => {
    const [run] = await db().select().from(schema.fxRevaluations).where(eq(schema.fxRevaluations.status, "posted"));
    await saveSettings("accounting", { lockDate: "2026-11-30" }, userId);
    await expect(cancelRevaluation(userId, run.id, "Wrong EUR rate")).rejects.toThrow(/locked/);
    await saveSettings("accounting", { lockDate: "" }, userId);
    await cancelRevaluation(userId, run.id, "Wrong EUR rate");
    expect(await bal("4930", "2026-11-30")).toBe(0);
    expect(await bal("4930")).toBe(0);
    await expect(cancelRevaluation(userId, run.id, "again")).rejects.toThrow(/already cancelled/);
    await saveRate(userId, { currency: "EUR", rateDate: "2026-11-27", rate: 5.0 });
    // INV-A was settled in December, which does not change what was open at 30 Nov.
    const again = await postRevaluation(userId, "2026-11");
    expect([again.gain, again.runNo === run.runNo]).toEqual(["27.00", false]);
    expect(await bal("4930", "2026-11-30")).toBe(-27);
    await expectNil();
  });

  it("refuses a month in a locked period", async () => {
    await saveSettings("accounting", { lockDate: "2026-10-31" }, userId);
    await expect(postRevaluation(userId, "2026-10")).rejects.toThrow(/locked period/);
    await saveSettings("accounting", { lockDate: "" }, userId);
  });
});
