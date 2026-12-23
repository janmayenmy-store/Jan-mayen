/**
 * Phase 3: the tax computation and capital allowance schedule. Calendar financial years, one partner.
 *
 * FY2024 (YA 2024), the first computation in the ERP:
 *   other income 50,000; rent 12,000; miscellaneous 1,000 (50% deductible); tax expense 2,000; depreciation runs
 *   March–December. Hand adjustments: add 100 (business), deduct 500 (total income). Brought forward from the
 *   tax agent: losses 1,000, unabsorbed allowances 200.
 *   Assets: A sewing machine 10,000 (office, IA 20% AA 10%), B laptop 1,800 (small value), C steamer 2,500
 *   (marked small value but over RM2,000, so computers IA 20% AA 20%), E cutting table 4,000 bought in 2023
 *   (residual 2,400 brought forward).
 *     Adjusted income 37,600; allowances A 3,000 + B 1,800 + C 1,000 + E 400 = 6,200, plus 200 b/f, all used;
 *     statutory income 31,200; losses 1,000 → 30,200; donation 500 → chargeable 29,700; tax 17% = 5,049.
 * FY2025 (YA 2025): other income 1,000; rent 5,000. C sold 30 June for 1,200; A sold 30 September for 9,000.
 *     Adjusted loss 4,000; balancing charge on A 2,000 (9,000 − 7,000); balancing allowance on C 300;
 *     E 400. Allowances 700 used against the charge; statutory income 1,300; this year's loss uses it;
 *     losses carried forward 2,700; chargeable 0.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { eq, sql } from "drizzle-orm";
import ExcelJS from "exceljs";
import { closeDb, db, schema } from "@/lib/db";
import { createManualJournal } from "@/lib/services/accounting";
import { createAsset, disposeAsset, runDepreciation } from "@/lib/services/fixed-assets";
import { accountBalances } from "@/lib/services/ledger";
import { createPartner } from "@/lib/services/partners";
import { closeFinancialYear } from "@/lib/services/year-end";
import {
  RATE_PRESETS,
  finaliseTaxComputation,
  reopenTaxComputation,
  saveAccountTreatments,
  saveAssetTax,
  saveCategoryAllowances,
  saveRateSet,
  saveTaxInputs,
  taxComputation,
  taxComputationDoc,
  taxOnIncome,
  validateBands,
} from "@/lib/services/tax-computation";
import { toPdf, toPdfPack, toXlsx, toXlsxPack } from "@/lib/export";
import { can } from "@/lib/auth/rbac";
import { fixedAssetSchedule, fixedAssetScheduleDoc } from "@/lib/services/fixed-asset-schedule";
import { yearEndPack } from "@/lib/services/year-end-pack";
import { resetDatabase } from "../helpers/db";

let fm: string;
let director: string;
let bankAccountId: string;
const asset: Record<string, string> = {};
const jn = (date: string, description: string, dr: string, cr: string, amount: number) =>
  createManualJournal(fm, { date, description, lines: [{ accountCode: dr, debit: amount }, { accountCode: cr, credit: amount }] });
const llp = RATE_PRESETS.find((p) => p.id === "llp_sme")!;
/** The database's own message: drizzle wraps it as "Failed query". */
async function dbError(p: Promise<unknown>) {
  try {
    await p;
    return "no error";
  } catch (e) {
    const err = e as { cause?: { message?: string }; message?: string };
    return err.cause?.message ?? err.message ?? String(e);
  }
}

beforeAll(async () => {
  await resetDatabase();
  const [u1] = await db().insert(schema.users).values({ email: "tax-fm@example.com", name: "Finance", role: "finance_manager", passwordHash: "x" }).returning();
  const [u2] = await db().insert(schema.users).values({ email: "tax-dir@example.com", name: "Director", role: "director", passwordHash: "x" }).returning();
  fm = u1.id;
  director = u2.id;
  const [bank] = await db().select().from(schema.bankAccounts).limit(1);
  bankAccountId = bank.id;
  const cats = await db().select().from(schema.assetCategories);
  const office = cats.find((c) => c.name === "Office equipment")!.id;
  const computers = cats.find((c) => c.name === "Computers & IT equipment")!.id;

  await jn("2024-01-02", "Partners' capital", "1010", "3000", 100000);
  await jn("2024-06-30", "Other income", "1010", "4900", 50000);
  await jn("2024-07-31", "Rent", "6600", "1010", 12000);
  await jn("2024-08-15", "Entertainment", "6990", "1010", 1000);
  await jn("2024-12-31", "Tax provision", "7000", "2300", 2000);
  asset.E = (
    await createAsset(fm, { name: "Cutting table", categoryId: office, acquisitionDate: "2023-05-01", cost: 4000, usefulLifeMonths: 60, funding: "opening", openingDate: "2024-01-01", openingAccumulated: 600, openingThrough: "2024-02" })
  ).id;
  asset.A = (await createAsset(fm, { name: "Sewing machine", categoryId: office, acquisitionDate: "2024-03-01", cost: 10000, usefulLifeMonths: 60, funding: "bank", bankAccountId })).id;
  asset.B = (await createAsset(fm, { name: "Laptop", categoryId: computers, acquisitionDate: "2024-05-10", cost: 1800, usefulLifeMonths: 36, funding: "bank", bankAccountId })).id;
  asset.C = (await createAsset(fm, { name: "Steamer", categoryId: computers, acquisitionDate: "2024-06-01", cost: 2500, usefulLifeMonths: 36, funding: "bank", bankAccountId })).id;
  for (let m = 3; m <= 12; m++) await runDepreciation(fm, `2024-${String(m).padStart(2, "0")}`);

  await jn("2025-03-01", "Other income", "1010", "4900", 1000);
  await jn("2025-04-01", "Rent", "6600", "1010", 5000);
  await disposeAsset(fm, asset.C, { date: "2025-06-30", proceeds: 1200, bankAccountId });
  await disposeAsset(fm, asset.A, { date: "2025-09-30", proceeds: 9000, bankAccountId });
  await createPartner(fm, { name: "Aina", profitSharePct: 100, joinedOn: "2024-01-01" });
});

afterAll(async () => {
  await closeDb();
});

describe("rates", () => {
  it("checks the bands and works out tax band by band", () => {
    expect(() => validateBands([])).toThrow(/at least one/);
    expect(() => validateBands([{ upTo: 600000, ratePct: 17 }])).toThrow(/last band/);
    expect(() => validateBands([{ upTo: 600000, ratePct: 17 }, { upTo: 500000, ratePct: 20 }, { upTo: null, ratePct: 24 }])).toThrow(/higher than the one before/);
    expect(() => validateBands([{ upTo: null, ratePct: 140 }])).toThrow(/between 0% and 100%/);
    const t = taxOnIncome(70000000, llp.bands);
    expect(t.taxSen).toBe(12600000); // 600,000 × 17% + 100,000 × 24%
    expect(t.lines.map((l) => [l.from, l.upTo, l.income, l.tax])).toEqual([
      [0, 600000, 600000, 102000],
      [600000, null, 100000, 24000],
    ]);
    expect(taxOnIncome(0, llp.bands).taxSen).toBe(0);
    expect(taxOnIncome(2970000, llp.bands).taxSen).toBe(504900);
  });

  it("needs a source and records who confirmed the rates", async () => {
    await expect(saveRateSet(fm, { yearOfAssessment: 2024, bands: llp.bands, smallValueMax: 2000, smallValueCap: 20000, source: "" })).rejects.toThrow(/where the rates come from/);
    const r = await saveRateSet(fm, { yearOfAssessment: 2024, bands: llp.bands, smallValueMax: llp.smallValueMax, smallValueCap: llp.smallValueCap, source: llp.source });
    expect([r.confirmedBy, r.smallValueMax, r.smallValueCap]).toEqual([fm, "2000.00", "20000.00"]);
    const [log] = await db().select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "accounting.tax.rates"));
    expect(log.summary).toMatch(/YA 2024: 17% to RM 600,000, 24%/);
  });
});

describe("the first computation (FY2024)", () => {
  it("lists everything missing before it can be finalised", async () => {
    const c = await taxComputation("2024-12-31");
    const blocks = c.issues.filter((i) => i.level === "block").map((i) => i.message);
    expect(blocks.some((m) => /tax treatment of 3 account\(s\).*4900 Other Income.*6600 Rental.*6990 Miscellaneous/.test(m))).toBe(true);
    expect(blocks.some((m) => /capital allowance rates for the asset categories (Office equipment, Computers|Computers & IT equipment, Office)/.test(m))).toBe(true);
    expect(blocks.some((m) => /residual expenditure brought forward .* for FA-/.test(m))).toBe(true);
    expect(blocks.some((m) => /first tax computation in the ERP/.test(m))).toBe(true);
    expect(blocks.some((m) => /Close the financial year/.test(m))).toBe(true);
    expect(c.canFinalise).toBe(false);
    await expect(finaliseTaxComputation(fm, "2024-12-31")).rejects.toThrow(/Close the financial year/);
  });

  it("validates treatments and asset values", async () => {
    await expect(saveAccountTreatments(fm, [{ accountCode: "4900", treatment: "deductible" }])).rejects.toThrow(/taxable or not taxable/);
    await expect(saveAccountTreatments(fm, [{ accountCode: "6990", treatment: "partly_deductible", deductiblePct: 100 }])).rejects.toThrow(/between 0% and 100%/);
    await expect(saveAccountTreatments(fm, [{ accountCode: "7000", treatment: "not_deductible" }])).rejects.toThrow(/adds it back itself/);
    await expect(saveAccountTreatments(fm, [{ accountCode: "1010", treatment: "deductible" }])).rejects.toThrow(/not an income or expense account/);
    await expect(saveAssetTax(fm, asset.E, { taxResidualBf: 5000, taxSmallValue: false })).rejects.toThrow(/more than the asset's cost/);
    await expect(saveCategoryAllowances(fm, (await db().select().from(schema.assetCategories).limit(1))[0].id, { caInitialPct: 20, caAnnualPct: null, caQeCap: null })).rejects.toThrow(/both/);
  });

  it("works out adjusted income, allowances, losses and tax", async () => {
    const r1 = await saveAccountTreatments(fm, [
      { accountCode: "4900", treatment: "taxable" },
      { accountCode: "6600", treatment: "deductible" },
      { accountCode: "6990", treatment: "partly_deductible", deductiblePct: 50, note: "Entertainment of clients" },
    ]);
    expect(r1.changed).toBe(3);
    expect((await saveAccountTreatments(fm, [{ accountCode: "4900", treatment: "taxable" }])).changed).toBe(0);
    const cats = await db().select().from(schema.assetCategories);
    await saveCategoryAllowances(fm, cats.find((c) => c.name === "Office equipment")!.id, { caInitialPct: 20, caAnnualPct: 10, caQeCap: null });
    await saveCategoryAllowances(fm, cats.find((c) => c.name === "Computers & IT equipment")!.id, { caInitialPct: 20, caAnnualPct: 20, caQeCap: null });
    await saveAssetTax(fm, asset.E, { taxResidualBf: 2400, taxSmallValue: false });
    await saveAssetTax(fm, asset.B, { taxResidualBf: null, taxSmallValue: true });
    await saveAssetTax(fm, asset.C, { taxResidualBf: null, taxSmallValue: true });
    await saveTaxInputs(fm, "2024-12-31", {
      adjustments: [
        { id: "x", description: "Penalty for late filing", kind: "add", stage: "business", amount: 100 },
        { id: "y", description: "Approved donation", kind: "deduct", stage: "total", amount: 500 },
      ],
      lossesBf: 1000,
      unabsorbedCaBf: 200,
    });

    const c = await taxComputation("2024-12-31");
    const r = c.result;
    const dep = -((await accountBalances(db(), { from: "2024-01-01", to: "2024-12-31", codes: ["6900"] }))[0].netSen / 100);
    expect(dep).toBeLessThan(0);
    expect(r.profit).toBeCloseTo(50000 - 12000 - 1000 - 2000 + dep, 2);
    expect(r.addBacks.map((a) => [a.code, a.basis, a.amount])).toEqual([
      ["6900", "register", -dep],
      ["6990", "treatment", 500],
      ["7000", "tax_expense", 2000],
      [null, "manual", 100],
    ]);
    expect(r.deductions).toEqual([]);
    expect(r.adjustedIncome).toBe(37600);
    const byNo = Object.fromEntries(r.ca.assets.map((a) => [a.name, [a.qe, a.residualBf, a.initial, a.annual, a.smallValue, a.residualCf]]));
    expect(byNo).toEqual({
      "Cutting table": [4000, 2400, 0, 400, 0, 2000],
      "Sewing machine": [10000, null, 2000, 1000, 0, 7000],
      Laptop: [1800, null, 0, 0, 1800, 0],
      Steamer: [2500, null, 500, 500, 0, 1500],
    });
    expect(c.issues.some((i) => i.level === "warn" && /costs more than RM 2,000/.test(i.message))).toBe(true);
    expect([r.ca.current, r.unabsorbedCaBf, r.caUsed, r.unabsorbedCaCf, r.statutoryIncome]).toEqual([6200, 200, 6400, 0, 31200]);
    expect([r.lossesBf, r.lossesBfUsed, r.aggregateIncome, r.otherDeductionsUsed, r.chargeableIncome, r.lossesCf]).toEqual([1000, 1000, 30200, 500, 29700, 0]);
    expect(r.tax).toBe(5049);
    expect(r.broughtForward).toEqual({ from: "inputs" });
    expect(c.issues.filter((i) => i.level === "block").map((i) => i.message)).toEqual(["Close the financial year before finalising its tax computation, so the profit cannot change."]);
  });

  it("finalises once the year is closed, and keeps the result", async () => {
    await closeFinancialYear(fm, "2024-12-31");
    const saved = await finaliseTaxComputation(fm, "2024-12-31");
    expect([saved.status, saved.chargeableIncome, saved.tax, saved.finalisedBy]).toEqual(["final", "29700.00", "5049.00", fm]);
    const c = await taxComputation("2024-12-31");
    expect([c.record?.status, c.canFinalise, c.canReopen, c.result.tax]).toEqual(["final", false, true, 5049]);
    await expect(finaliseTaxComputation(fm, "2024-12-31")).rejects.toThrow(/already final/);
    await expect(saveTaxInputs(fm, "2024-12-31", { adjustments: [] })).rejects.toThrow(/Reopen it/);
    await expect(saveRateSet(fm, { yearOfAssessment: 2024, bands: [{ upTo: null, ratePct: 24 }], smallValueMax: null, smallValueCap: null, source: "Changed my mind about it" })).rejects.toThrow(/is final/);
  });

  it("is protected by the database", async () => {
    const [row] = await db().select().from(schema.taxComputations).where(eq(schema.taxComputations.yearEnd, "2024-12-31"));
    expect(await dbError(db().execute(sql`UPDATE tax_computations SET tax = 0 WHERE id = ${row.id}`))).toMatch(/can only be marked as reopened/);
    expect(await dbError(db().execute(sql`UPDATE tax_computations SET status = 'reopened', reopened_at = now(), reopened_by = ${fm}, reopen_reason = 'x', tax = 1 WHERE id = ${row.id}`))).toMatch(/can only be marked as reopened/);
    expect(await dbError(db().execute(sql`UPDATE tax_computations SET status = 'reopened' WHERE id = ${row.id}`))).toMatch(/can only be marked as reopened/);
    expect(await dbError(db().execute(sql`DELETE FROM tax_computations WHERE id = ${row.id}`))).toMatch(/cannot be deleted/);
  });
});

describe("the next year (FY2025)", () => {
  it("carries amounts forward and works out balancing charges and allowances", async () => {
    await saveRateSet(fm, { yearOfAssessment: 2025, bands: llp.bands, smallValueMax: 2000, smallValueCap: 20000, source: llp.source });
    await saveTaxInputs(fm, "2025-12-31", { adjustments: [], lossesBf: 99999, unabsorbedCaBf: 99999 });
    const c = await taxComputation("2025-12-31");
    const r = c.result;
    expect(r.broughtForward).toMatchObject({ from: "previous", yearEnd: "2024-12-31" });
    expect([r.lossesBf, r.unabsorbedCaBf]).toEqual([0, 0]);
    expect(r.adjustedIncome).toBe(-4000);
    expect(r.addBacks.every((a) => a.basis === "register")).toBe(true);
    const byName = Object.fromEntries(r.ca.assets.map((a) => [a.name, [a.residualBf, a.annual, a.disposalValue, a.balancingAllowance, a.balancingCharge, a.residualCf]]));
    expect(byName).toEqual({
      "Cutting table": [2000, 400, null, 0, 0, 1600],
      "Sewing machine": [7000, 0, 9000, 0, 2000, 0],
      Laptop: [0, 0, null, 0, 0, 0],
      Steamer: [1500, 0, 1200, 300, 0, 0],
    });
    expect([r.ca.current, r.ca.balancingCharge, r.caUsed, r.unabsorbedCaCf, r.statutoryIncome]).toEqual([700, 2000, 700, 0, 1300]);
    expect([r.aggregateIncome, r.currentLoss, r.currentLossUsed, r.chargeableIncome, r.lossesCf, r.tax]).toEqual([1300, 4000, 1300, 0, 2700, 0]);
    expect(c.issues.filter((i) => /within two years/.test(i.message)).length).toBe(2);
  });

  it("cannot reopen an earlier year while a later one is final, and keeps the reopened record", async () => {
    await closeFinancialYear(fm, "2025-12-31");
    const fy25 = await finaliseTaxComputation(fm, "2025-12-31");
    const [fy24] = await db().select().from(schema.taxComputations).where(eq(schema.taxComputations.yearEnd, "2024-12-31"));
    await expect(reopenTaxComputation(director, fy24.id, "Agent's comments")).rejects.toThrow(/year ended 31 Dec 2025 first/);
    expect((await taxComputation("2024-12-31")).canReopen).toBe(false);
    await expect(reopenTaxComputation(director, fy25.id, "no")).rejects.toThrow(/Give the reason/);
    const { reopened, draft } = await reopenTaxComputation(director, fy25.id, "Tax agent changed the allowances");
    expect([reopened.status, reopened.reopenedBy, reopened.tax, draft.status]).toEqual(["reopened", director, "0.00", "draft"]);
    expect(draft.inputs).toEqual(fy25.inputs);
    expect(await dbError(db().execute(sql`UPDATE tax_computations SET reopen_reason = 'changed' WHERE id = ${fy25.id}`))).toMatch(/was reopened and cannot change/);
    expect(await dbError(db().execute(sql`UPDATE tax_computations SET status = 'reopened', reopened_at = now(), reopened_by = ${fm}, reopen_reason = 'x' WHERE id = ${draft.id}`))).toMatch(/Only a final/);
    const c = await taxComputation("2025-12-31");
    expect([c.record?.status, c.history.length, c.history[0].reopenReason]).toEqual(["draft", 1, "Tax agent changed the allowances"]);
    // Now the earlier year is the latest final one.
    expect((await taxComputation("2024-12-31")).canReopen).toBe(true);
  });

  it("exports the computation and the allowance schedule", async () => {
    const doc = taxComputationDoc(await taxComputation("2024-12-31"));
    expect(doc.sheets.map((s) => s.name)).toEqual(["Tax computation", "Capital allowances", "Capital allowance detail", "Open points"]);
    const items = doc.sheets[0].rows.map((r) => [r.item, r.amount]);
    expect(items).toContainEqual(["Chargeable income", 29700]);
    expect(items).toContainEqual(["Tax", 5049]);
    expect(doc.sheets[1].rows.at(-1)).toMatchObject({ asset: "Total", qe: 18300, residualBf: 2400, allowances: 6200, residualCf: 10500 });
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await toXlsx(doc)) as unknown as ArrayBuffer);
    expect(wb.worksheets.map((w) => w.name)).toEqual(["Summary", "Tax computation", "Capital allowances", "Capital allowance detail", "Open points"]);
    const pdf = await toPdf(doc);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
  });
});

describe("the fixed asset schedule and the year-end pack", () => {
  const fy2024 = { start: "2024-01-01", end: "2024-12-31" };
  const fy2025 = { start: "2025-01-01", end: "2025-12-31" };

  it("moves cost and depreciation from the opening to the closing balance", async () => {
    const y1 = await fixedAssetSchedule(fy2024);
    expect(y1.totals).toMatchObject({ costBf: 4000, additions: 14300, disposals: 0, costCf: 18300 });
    expect(y1.totals.accBf + y1.totals.charge - y1.totals.eliminated).toBeCloseTo(y1.totals.accCf, 2);
    const y2 = await fixedAssetSchedule(fy2025);
    // Cost carried forward is next year's cost brought forward; the two disposals leave the register.
    expect([y2.totals.costBf, y2.totals.disposals, y2.totals.costCf]).toEqual([18300, 12500, 5800]);
    expect(y2.totals.accBf).toBeCloseTo(y1.totals.accCf, 2);
    expect(y2.rows.reduce((n, r) => n + (r.proceeds ?? 0), 0)).toBe(10200);
    const doc = await fixedAssetScheduleDoc(fy2025);
    expect(doc.sheets.map((s) => s.name)).toEqual(["Cost", "Accumulated depreciation", "Disposals", "Ledger comparison", "Assets"]);
  });

  it("puts every report for the year in one workbook and one PDF", async () => {
    const { pack, docs } = await yearEndPack(fy2024, (p) => can("finance_manager", p), "Finance");
    const titles = docs.map((d) => d.title);
    expect(titles[0]).toMatch(/Profit and loss|Income statement/i);
    expect(titles.some((t) => /Tax computation/i.test(t))).toBe(true);
    expect(titles.some((t) => /Fixed asset schedule/i.test(t))).toBe(true);
    expect(titles.at(-1)).toMatch(/General ledger/i);
    expect(pack.meta.find((m) => m.label === "Year of assessment")?.value).toBe("2024");
    expect(pack.meta.find((m) => m.label === "Year-end close")?.value).toMatch(/^Closed/);

    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load((await toXlsxPack(pack, docs)) as unknown as ArrayBuffer);
    const names = wb.worksheets.map((w) => w.name);
    expect(names[0]).toBe("Contents");
    expect(names.length).toBe(1 + docs.reduce((n, d) => n + d.sheets.length + (d.kpis?.length || d.meta.length || d.notes.length ? 1 : 0), 0));
    expect(names.every((n) => n.length <= 31)).toBe(true);
    expect(new Set(names.map((n) => n.toLowerCase())).size).toBe(names.length);
    expect(names.slice(1).every((n) => /^\d\d /.test(n))).toBe(true);
    const contents = wb.getWorksheet("Contents")!;
    expect(contents.getCell("A1").value).toBe(pack.title);
    const listed: string[] = [];
    contents.eachRow((row) => {
      if (/^\d\d$/.test(String(row.getCell(1).value ?? ""))) listed.push(String(row.getCell(2).value));
    });
    expect(listed).toEqual(titles);

    const pdf = await toPdfPack(pack, docs);
    expect(pdf.subarray(0, 5).toString()).toBe("%PDF-");
    expect(pdf.length).toBeGreaterThan(10000);
  });

  it("leaves out reports the user may not see", async () => {
    const { docs } = await yearEndPack(fy2024, (p) => p !== "inventory.valuation" && p !== "purchasing.view", "Someone");
    const titles = docs.map((d) => d.title).join(" | ");
    expect(titles).not.toMatch(/Stock valuation/i);
    expect(titles).not.toMatch(/Purchase report/i);
  });
});

