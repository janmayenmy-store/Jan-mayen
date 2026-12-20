/**
 * Phase 1 — fixed asset register and depreciation.
 *
 * Audit test 6 ("Equipment RM6,000, 5-year life: RM1,200 a year, RM100 a month") now passes from the
 * depreciation run instead of manual journals, and the register reconciles to 1500/1510 with nil difference.
 */
import { eq, sql } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { accountBalances } from "@/lib/services/ledger";
import { createManualJournal } from "@/lib/services/accounting";
import { createSupplierInvoice, postSupplierInvoice, voidSupplierInvoice } from "@/lib/services/purchasing";
import {
  cancelAsset,
  createAsset,
  createAssetCategory,
  disposeAsset,
  previewDepreciation,
  reverseDepreciationRun,
  runDepreciation,
  scheduledAccumulated,
} from "@/lib/services/fixed-assets";
import { assetDetail, depreciationRuns, listAssets, unregisteredInvoiceLines } from "@/lib/services/fixed-assets-queries";
import { reconcileAll, reconcileFixedAssets } from "@/lib/services/reconciliation";
import { saveSettings } from "@/lib/settings";
import { resetDatabase } from "../helpers/db";

let userId: string;
let bankAccountId: string;
let supplierId: string;
let officeCat: string;
let itCat: string;

const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;

async function entryLines(sourceType: string, sourceId: string, event = "main") {
  const r = await db().execute<{ code: string; debit: string; credit: string }>(sql`
    SELECT a.code, l.debit, l.credit FROM journal_lines l
    JOIN accounts a ON a.id = l.account_id JOIN journal_entries e ON e.id = l.journal_entry_id
    WHERE e.source_type = ${sourceType} AND e.source_id = ${sourceId} AND e.source_event = ${event}
    ORDER BY a.code, l.debit DESC`);
  return r.rows.map((x) => `${x.code} ${Number(x.debit) ? "Dr" : "Cr"} ${Number(x.debit) || Number(x.credit)}`);
}

async function expectNil() {
  const r = await reconcileFixedAssets();
  expect([r.cost.status, r.cost.differenceSen, r.depreciation.status, r.depreciation.differenceSen]).toEqual(["nil", 0, "nil", 0]);
  return r;
}

beforeAll(async () => {
  await resetDatabase();
  const [u] = await db().insert(schema.users).values({ email: "assets@example.com", name: "Assets", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
  const [s] = await db().insert(schema.suppliers).values({ code: "EQP", name: "Example Equipment Sdn Bhd", paymentTermsDays: 30 }).returning();
  supplierId = s.id;
  const cats = await db().select().from(schema.assetCategories);
  officeCat = cats.find((c) => c.name === "Office equipment")!.id;
  itCat = cats.find((c) => c.name === "Computers & IT equipment")!.id;
});
afterAll(async () => {
  await closeDb();
});

describe("schedule", () => {
  it("spreads rounding so the charges add up to the depreciable amount exactly", () => {
    const a = { cost: "1000.00", residualValue: "0", usefulLifeMonths: 3, depreciationStart: "2026-01-01", openingAccumulated: "0", openingThrough: null };
    const acc = ["2025-12-01", "2026-01-01", "2026-02-01", "2026-03-01", "2026-04-01"].map((p) => scheduledAccumulated(a, p));
    expect(acc).toEqual([0, 33333, 66667, 100000, 100000]);
  });

  it("continues from depreciation already charged, over the life that remains", () => {
    const a = { cost: "3600.00", residualValue: "0", usefulLifeMonths: 36, depreciationStart: "2025-09-01", openingAccumulated: "1200.00", openingThrough: "2026-08-01" };
    expect(scheduledAccumulated(a, "2026-08-01")).toBe(120000);
    expect(scheduledAccumulated(a, "2026-09-01")).toBe(130000);
    expect(scheduledAccumulated(a, "2028-08-01")).toBe(360000);
  });
});

describe("audit test 6: equipment RM 6,000 over 5 years", () => {
  let assetId: string;
  it("registers the purchase paid from the bank", async () => {
    const a = await createAsset(userId, { name: "Sewing machine", categoryId: officeCat, acquisitionDate: "2026-09-10", cost: 6000, usefulLifeMonths: 60, funding: "bank", bankAccountId });
    assetId = a.id;
    expect(a.depreciationStart).toBe("2026-09-01");
    expect(await entryLines("fixed_asset", a.id, "acquisition")).toEqual(["1010 Cr 6000", "1500 Dr 6000"]);
    await expectNil();
  });

  it("charges RM 100 a month from the depreciation run", async () => {
    expect((await previewDepreciation("2026-09")).total).toBe("100.00");
    const sep = await runDepreciation(userId, "2026-09");
    expect([sep.total, sep.assets]).toEqual(["100.00", 1]);
    expect(await entryLines("depreciation", sep.runId)).toEqual(["1510 Cr 100", "6900 Dr 100"]);
    await runDepreciation(userId, "2026-10");
    expect([await bal("6900"), await bal("1510"), await bal("1500")]).toEqual([200, -200, 6000]);
    const d = await assetDetail(assetId);
    expect([d!.accumulated, d!.nbv, d!.schedule.length]).toEqual(["200.00", "5800.00", 60]);
    expect(d!.schedule.slice(0, 3).map((s) => [s.period, s.charge, s.charged])).toEqual([
      ["2026-09-01", "100.00", true],
      ["2026-10-01", "100.00", true],
      ["2026-11-01", "100.00", false],
    ]);
    await expectNil();
  });

  it("runs month by month, never twice and never in advance", async () => {
    await expect(runDepreciation(userId, "2026-10")).rejects.toThrow(/already been depreciated/);
    await expect(runDepreciation(userId, "2026-12")).rejects.toThrow(/Depreciate November 2026 first/);
    await expect(runDepreciation(userId, "2099-01")).rejects.toThrow(/not in advance/);
  });

  it("reverses only the latest run, and a reversed month can be run again", async () => {
    const [sep] = await db().select().from(schema.depreciationRuns).where(eq(schema.depreciationRuns.period, "2026-09-01"));
    await expect(reverseDepreciationRun(userId, sep.id, "test")).rejects.toThrow(/Only the latest run/);
    const [oct] = await db().select().from(schema.depreciationRuns).where(eq(schema.depreciationRuns.period, "2026-10-01"));
    await reverseDepreciationRun(userId, oct.id, "Asset life was wrong");
    expect(await bal("1510")).toBe(-100);
    await expectNil();
    const again = await runDepreciation(userId, "2026-10");
    expect(again.total).toBe("100.00");
    expect(await bal("1510")).toBe(-200);
    // What the register page shows: the runs newest first with their entries, the next month due, and the asset's book value.
    const runs = await depreciationRuns();
    expect(runs.next).toBe("2026-11-01");
    expect(runs.runs.map((r) => [r.period, r.status, r.total, r.assets, !!r.entry_no])).toEqual([
      ["2026-10-01", "posted", "100.00", 1, true],
      ["2026-10-01", "reversed", "100.00", 1, true],
      ["2026-09-01", "posted", "100.00", 1, true],
    ]);
    const [row] = (await listAssets({ status: "active" })).filter((r) => r.id === assetId);
    expect([row.cost, row.accumulated, row.nbv, row.fullyDepreciated]).toEqual(["6000.00", "200.00", "5800.00", false]);
  });

  it("refuses a run for a locked month", async () => {
    await saveSettings("accounting", { lockDate: "2026-11-30" }, userId);
    await expect(runDepreciation(userId, "2026-11")).rejects.toThrow(/locked period/);
    await saveSettings("accounting", { lockDate: "" }, userId);
  });
});

describe("registering assets bought on supplier invoices", () => {
  let invId: string;
  let lineId: string;
  it("lists an invoice line on an asset account until it is registered, at the ringgit the invoice posted", async () => {
    const inv = await createSupplierInvoice(userId, {
      supplierId,
      supplierInvoiceNo: "EQ-77",
      invoiceDate: "2026-10-05",
      lines: [
        { description: "Laptop", accountCode: "1500", quantity: 1, unitPrice: 4000, taxAmount: 0 },
        { description: "Setup fee", accountCode: "6310", quantity: 1, unitPrice: 200, taxAmount: 0 },
      ],
    });
    invId = inv.id;
    await postSupplierInvoice(inv.id, userId);
    const pending = await unregisteredInvoiceLines();
    expect(pending.map((l) => [l.description, l.amountSen])).toEqual([["Laptop", 400000]]);
    lineId = pending[0].lineId;
    const r = await expectNil();
    expect(r.cost.items).toEqual([{ label: "Bought on supplier invoices, not yet in the register", amountSen: 400000, detail: "1 invoice line" }]);
  });

  it("refuses the wrong category's account, then registers the line without a second ledger entry", async () => {
    const [cat] = await db().insert(schema.accounts).values({ code: "1520", name: "Motor Vehicles", type: "asset", subtype: "fixed_asset", cashFlowCategory: "investing" }).returning();
    await db().insert(schema.accounts).values({ code: "1530", name: "Accumulated Depreciation — Motor Vehicles", type: "asset", subtype: "fixed_asset", cashFlowCategory: "investing" });
    const vehicles = await createAssetCategory(userId, { name: "Motor vehicles", costAccountCode: cat.code, accumulatedAccountCode: "1530", expenseAccountCode: "6900", defaultLifeMonths: 60 });
    await expect(createAsset(userId, { name: "Laptop", categoryId: vehicles.id, acquisitionDate: "", funding: "supplier_invoice", supplierInvoiceLineId: lineId })).rejects.toThrow(/posted to account 1500/);
    const before = await db().select({ n: sql<number>`count(*)::int` }).from(schema.journalEntries);
    const a = await createAsset(userId, { name: "Laptop", categoryId: itCat, acquisitionDate: "", funding: "supplier_invoice", supplierInvoiceLineId: lineId });
    expect([a.cost, a.acquisitionDate, a.supplierId, a.usefulLifeMonths]).toEqual(["4000.00", "2026-10-05", supplierId, 36]);
    const after = await db().select({ n: sql<number>`count(*)::int` }).from(schema.journalEntries);
    expect(after[0].n).toBe(before[0].n);
    expect(await unregisteredInvoiceLines()).toEqual([]);
    await expect(createAsset(userId, { name: "Again", categoryId: itCat, acquisitionDate: "", funding: "supplier_invoice", supplierInvoiceLineId: lineId })).rejects.toThrow(/already registered/);
    await expectNil();
  });

  it("keeps the invoice from being voided while its line is an asset", async () => {
    await expect(voidSupplierInvoice(invId, userId, "test")).rejects.toThrow(/is fixed asset FA-/);
  });

  it("refuses accumulated depreciation on a supplier invoice", async () => {
    await expect(
      createSupplierInvoice(userId, { supplierId, supplierInvoiceNo: "EQ-78", invoiceDate: "2026-10-05", lines: [{ description: "x", accountCode: "1510", quantity: 1, unitPrice: 10 }] }),
    ).rejects.toThrow(/accumulated depreciation/);
  });

  it("charges a late-registered asset's missed months in its first run", async () => {
    // The laptop (Oct 2026, 36 months) joined after October was run: November charges October and November.
    const nov = await runDepreciation(userId, "2026-11");
    expect([nov.total, nov.catchUps]).toEqual([`${(100 + 2 * 111.11).toFixed(2)}`, 1]);
    await expectNil();
  });
});

describe("fixed-asset accounts follow the register", () => {
  it("refuses manual journals to asset accounts, in the app and in the database", async () => {
    await expect(
      createManualJournal(userId, { date: "2026-11-30", description: "Equipment", lines: [{ accountCode: "1500", debit: 50 }, { accountCode: "1010", credit: 50 }] }),
    ).rejects.toThrow(/fixed-asset account/);
    const msg = await db()
      .transaction(async (tx) => {
        const [e] = await tx.insert(schema.journalEntries).values({ entryNo: "T-FA-1", entryDate: "2026-11-30", description: "x", sourceType: "manual", sourceId: "T-FA-1" }).returning();
        const ids = await tx.select({ id: schema.accounts.id, code: schema.accounts.code }).from(schema.accounts).where(sql`code IN ('1510', '1010')`);
        await tx.insert(schema.journalLines).values([
          { journalEntryId: e.id, accountId: ids.find((i) => i.code === "1510")!.id, debit: "50", credit: "0" },
          { journalEntryId: e.id, accountId: ids.find((i) => i.code === "1010")!.id, debit: "0", credit: "50" },
        ]);
      })
      .then(() => "no error")
      .catch((e: { cause?: { message?: string }; message?: string }) => e.cause?.message ?? e.message ?? "");
    expect(msg).toMatch(/fixed-asset account kept in step with the asset register/);
  });

  it("registers equipment already in the ledger and brings in opening balances", async () => {
    // A legacy balance from before the register (made with the rule switched off, as old data would be).
    await db().execute(sql`ALTER TABLE journal_lines DISABLE TRIGGER journal_lines_control_accounts`);
    try {
      await db().transaction(async (tx) => {
        const [e] = await tx.insert(schema.journalEntries).values({ entryNo: "T-FA-2", entryDate: "2026-08-01", description: "Legacy equipment", sourceType: "manual", sourceId: "T-FA-2" }).returning();
        const ids = await tx.select({ id: schema.accounts.id, code: schema.accounts.code }).from(schema.accounts).where(sql`code IN ('1500', '1510', '6900', '1010')`);
        const id = (c: string) => ids.find((i) => i.code === c)!.id;
        await tx.insert(schema.journalLines).values([
          { journalEntryId: e.id, accountId: id("1500"), debit: "1200", credit: "0" },
          { journalEntryId: e.id, accountId: id("1010"), debit: "0", credit: "1200" },
          { journalEntryId: e.id, accountId: id("6900"), debit: "100", credit: "0" },
          { journalEntryId: e.id, accountId: id("1510"), debit: "0", credit: "100" },
        ]);
      });
    } finally {
      await db().execute(sql`ALTER TABLE journal_lines ENABLE TRIGGER journal_lines_control_accounts`);
    }
    let r = await reconcileFixedAssets();
    expect([r.cost.differenceSen, r.depreciation.differenceSen]).toEqual([120000, 10000]);
    await createAsset(userId, {
      name: "Shelving",
      categoryId: officeCat,
      acquisitionDate: "2026-07-01",
      cost: 1200,
      usefulLifeMonths: 12,
      funding: "existing",
      openingAccumulated: 100,
      openingThrough: "2026-07",
    });
    await expectNil();

    const opening = await createAsset(userId, {
      name: "Photo studio lights",
      categoryId: officeCat,
      acquisitionDate: "2025-09-01",
      cost: 3600,
      usefulLifeMonths: 36,
      funding: "opening",
      openingAccumulated: 1200,
      openingThrough: "2026-08",
      openingDate: "2026-08-31",
    });
    expect(await entryLines("fixed_asset", opening.id, "acquisition")).toEqual(["1500 Dr 3600", "1510 Cr 1200", "3900 Cr 2400"]);
    r = await expectNil();
    expect(r.cost.items).toEqual([]);
  });
});

describe("disposal", () => {
  it("charges the disposal month, removes cost and depreciation and books the gain", async () => {
    // Sewing machine: RM 6,000, depreciated Sep–Nov (RM 300). Sold in December for RM 5,800.
    const [sm] = await db().select().from(schema.fixedAssets).where(eq(schema.fixedAssets.name, "Sewing machine"));
    const r = await disposeAsset(userId, sm.id, { date: "2026-12-15", proceeds: 5800, bankAccountId, note: "Sold to a tailor" });
    expect([r.catchUp, r.nbv, r.gain]).toEqual(["100.00", "5600.00", "200.00"]);
    expect(await entryLines("fixed_asset", sm.id, "disposal")).toEqual(["1010 Dr 5800", "1500 Cr 6000", "1510 Dr 400", "1510 Cr 100", "4920 Cr 200", "6900 Dr 100"]);
    await expectNil();
    await expect(disposeAsset(userId, sm.id, { date: "2026-12-16" })).rejects.toThrow(/disposed/);
    // December's run skips it: the disposal already charged its last month.
    const dec = await previewDepreciation("2026-12");
    expect(dec.lines.map((l) => l.name)).not.toContain("Sewing machine");
  });

  it("refuses a disposal dated before months already depreciated", async () => {
    const [laptop] = await db().select().from(schema.fixedAssets).where(eq(schema.fixedAssets.name, "Laptop"));
    await expect(disposeAsset(userId, laptop.id, { date: "2026-10-20" })).rejects.toThrow(/depreciated up to November 2026/);
  });
});

describe("cancelling a registration made in error", () => {
  it("reverses the purchase entry, and is refused once the asset has been depreciated", async () => {
    const a = await createAsset(userId, { name: "Duplicate entry", categoryId: officeCat, acquisitionDate: "2026-12-01", cost: 500, funding: "bank", bankAccountId });
    await cancelAsset(userId, a.id, "Entered twice");
    expect(await bal("1500")).toBe(6000 - 6000 + 4000 + 1200 + 3600);
    await expectNil();
    const [laptop] = await db().select().from(schema.fixedAssets).where(eq(schema.fixedAssets.name, "Laptop"));
    await expect(cancelAsset(userId, laptop.id, "x")).rejects.toThrow(/has been depreciated/);
  });

  it("leaves every reconciliation clear", async () => {
    const all = await reconcileAll();
    expect(all.allClear).toBe(true);
  });
});
