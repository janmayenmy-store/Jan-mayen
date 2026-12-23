/**
 * Income tax computation for a financial year (the basis period of a year of assessment), with the capital
 * allowance schedule, for the tax agent to review.
 *
 * Nothing in it is assumed. The rates, the treatment of each account and the capital allowance rates are entered
 * and confirmed by the user (normally from the tax agent's advice), each with who confirmed it and, for the
 * rates, the source; until they are, the computation lists what is missing and cannot be finalised.
 *
 * The computation:
 *   Net profit per the accounts (the management ledger, for the financial year)
 *   + adjustments the ERP makes itself, because the accounting figure is replaced by a tax figure:
 *       - entries posted by the fixed-asset register (depreciation, and gains or losses on disposal), which
 *         capital allowances replace;
 *       - tax expense accounts: tax on the business's own income is not a deductible expense;
 *   + adjustments from each account's tax treatment (not deductible, partly deductible, not taxable);
 *   ± adjustments entered by hand at the business stage
 *   = adjusted income (or loss) of the business
 *   + balancing charges − capital allowances (this year's and unabsorbed ones brought forward), restricted to
 *     the income, so the rest is carried forward
 *   = statutory income of the business − business losses brought forward
 *   + other statutory income entered by hand = aggregate income
 *   − this year's business loss − other deductions entered by hand = total (chargeable) income, never below zero
 *   × the confirmed rate bands = tax.
 *
 * Capital allowances, per asset in the register (cancelled assets are left out):
 *   qualifying expenditure (QE) is the cost, up to the category's cap if it has one;
 *   in the year of purchase: initial allowance (IA) and annual allowance (AA) at the category's rates, or a
 *   special allowance of 100% for a small value asset within the year's limits;
 *   in later years: AA at the category's rate on QE, up to the residual expenditure left;
 *   in the year of disposal: no IA or AA; a balancing allowance (residual − disposal value) or a balancing charge
 *   (disposal value − residual, no more than the allowances claimed).
 * Residual expenditure, unabsorbed allowances and losses carry from the previous year's final computation. The
 * first computation made in the ERP takes them from the user (the tax agent's last computation).
 *
 * A draft is worked out afresh each time it is viewed. Finalising stores the whole result, which a database
 * trigger keeps unchanged; reopening one (Director or Super Administrator, with a reason) keeps it on record and
 * starts a new draft with the same inputs.
 */
import { randomUUID } from "node:crypto";
import { and, asc, desc, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema, type DbOrTx } from "@/lib/db";
import type { TaxAdjustment, TaxComputationInputs } from "@/lib/db/schema";
import { audit } from "@/lib/audit";
import { DomainError } from "@/lib/errors";
import { addDays, formatDate, formatDateTime, localDate, type Period } from "@/lib/dates";
import { fromSen, toSen, type Sen } from "@/lib/money";
import { getSettings } from "@/lib/settings";
import type { ReportDoc } from "@/lib/export";
import { accountBalances } from "./ledger";
import { isProfitAndLoss } from "./analytics/finance";
import { financialYears, fyFor } from "./year-end";

export class TaxError extends DomainError {}

/** Journal sources of the fixed-asset register: depreciation runs, acquisitions and disposals. */
export const ASSET_REGISTER_SOURCES = ["depreciation", "fixed_asset"];

const rm = (sen: Sen) => sen / 100;
const pctText = (n: number) => `${Number(n.toFixed(2))}%`;

/* ───────────────────────────── Rate sets ───────────────────────────── */

export type RateBand = { upTo: number | null; ratePct: number };

/**
 * Starting points for the rate form, each with where it comes from. None is applied until the user saves it as
 * the rates for a year of assessment, which records them as confirmed by that user.
 */
export const RATE_PRESETS: { id: string; label: string; bands: RateBand[]; smallValueMax: number | null; smallValueCap: number | null; source: string }[] = [
  {
    id: "llp_sme",
    label: "LLP, capital contribution up to RM2.5 million and gross business income up to RM50 million",
    bands: [
      { upTo: 600000, ratePct: 17 },
      { upTo: null, ratePct: 24 },
    ],
    smallValueMax: 2000,
    smallValueCap: 20000,
    source:
      "Rates: Public Ruling No. 8/2022, Taxation of Limited Liability Partnership, para 10.1(b): a resident LLP with capital contribution not exceeding RM2.5 million and gross business income not exceeding RM50 million is taxed at 17% on the first RM600,000 of chargeable income and 24% on the balance, from YA 2020, unless it is excluded (for example, controlled by a larger company). Small value assets: Public Ruling No. 4/2026, para 8: up to RM2,000 each, and for an LLP no more than RM20,000 of qualifying expenditure a year, from YA 2020.",
  },
  {
    id: "company_sme_2023",
    label: "Company SME bands for YA 2023–2024 (check with the tax agent whether they apply to the LLP)",
    bands: [
      { upTo: 150000, ratePct: 15 },
      { upTo: 600000, ratePct: 17 },
      { upTo: null, ratePct: 24 },
    ],
    smallValueMax: 2000,
    smallValueCap: 20000,
    source:
      "Rates: hasil.gov.my, Tax Rate of Company, YA 2023–2024: a resident company with paid-up capital up to RM2.5 million and gross business income up to RM50 million pays 15% on the first RM150,000, 17% on RM150,001 to RM600,000 and 24% on the balance. The page covers companies; confirm with the tax agent that the LLP qualifies. Small value assets: Public Ruling No. 4/2026, para 8 (LLP limits).",
  },
  {
    id: "standard",
    label: "24% on all chargeable income",
    bands: [{ upTo: null, ratePct: 24 }],
    smallValueMax: 2000,
    smallValueCap: 20000,
    source:
      "Rates: hasil.gov.my, Tax Rate of Company: 24% for a company that does not meet the conditions for the lower bands. Confirm with the tax agent for the LLP and the year. Small value assets: Public Ruling No. 4/2026, para 8 (LLP limits).",
  },
];

export type RateSetInput = { yearOfAssessment: number; bands: RateBand[]; smallValueMax: number | null; smallValueCap: number | null; source: string };

/** Bands must rise, the last must be open-ended, and every rate must be between 0 and 100. */
export function validateBands(bands: RateBand[]): RateBand[] {
  if (!bands.length) throw new TaxError("Enter at least one rate band.");
  if (bands.length > 10) throw new TaxError("Enter no more than 10 rate bands.");
  let floor = 0;
  bands.forEach((b, i) => {
    const last = i === bands.length - 1;
    if (!(b.ratePct >= 0 && b.ratePct <= 100)) throw new TaxError("Each rate must be between 0% and 100%.");
    if (last && b.upTo !== null) throw new TaxError("The last band must cover all income above the one before it (leave its upper limit empty).");
    if (!last) {
      if (b.upTo === null || !(b.upTo > floor)) throw new TaxError("Each band's upper limit must be higher than the one before it.");
      floor = b.upTo;
    }
  });
  return bands.map((b) => ({ upTo: b.upTo === null ? null : Math.round(b.upTo * 100) / 100, ratePct: Math.round(b.ratePct * 100) / 100 }));
}

export async function listRateSets() {
  return db()
    .select({
      id: schema.taxRateSets.id,
      yearOfAssessment: schema.taxRateSets.yearOfAssessment,
      bands: schema.taxRateSets.bands,
      smallValueMax: schema.taxRateSets.smallValueMax,
      smallValueCap: schema.taxRateSets.smallValueCap,
      source: schema.taxRateSets.source,
      confirmedAt: schema.taxRateSets.confirmedAt,
      confirmedBy: schema.users.name,
    })
    .from(schema.taxRateSets)
    .leftJoin(schema.users, eq(schema.users.id, schema.taxRateSets.confirmedBy))
    .orderBy(desc(schema.taxRateSets.yearOfAssessment));
}

async function finalFor(tx: DbOrTx, where: ReturnType<typeof eq>) {
  return tx.select({ id: schema.taxComputations.id, yearEnd: schema.taxComputations.yearEnd }).from(schema.taxComputations).where(and(eq(schema.taxComputations.status, "final"), where)).limit(1);
}

/** Saves (confirms) the rates for a year of assessment. Rates used by a final computation cannot change. */
export async function saveRateSet(userId: string, input: RateSetInput) {
  const ya = input.yearOfAssessment;
  if (!Number.isInteger(ya) || ya < 2000 || ya > 2100) throw new TaxError("Enter the year of assessment, for example 2026.");
  const bands = validateBands(input.bands);
  const source = input.source.trim();
  if (source.length < 10) throw new TaxError("Say where the rates come from (the public ruling, LHDN page or the tax agent's advice).");
  for (const v of [input.smallValueMax, input.smallValueCap]) if (v !== null && !(v > 0)) throw new TaxError("Small value asset limits must be above zero, or left empty.");
  return db().transaction(async (tx) => {
    const [used] = await finalFor(tx, eq(schema.taxComputations.yearOfAssessment, ya));
    if (used) throw new TaxError(`The tax computation for YA ${ya} is final, so its rates cannot change. Reopen the computation first.`);
    const [before] = await tx.select().from(schema.taxRateSets).where(eq(schema.taxRateSets.yearOfAssessment, ya)).limit(1);
    const values = {
      yearOfAssessment: ya,
      bands,
      smallValueMax: input.smallValueMax === null ? null : fromSen(toSen(input.smallValueMax)),
      smallValueCap: input.smallValueCap === null ? null : fromSen(toSen(input.smallValueCap)),
      source,
      confirmedBy: userId,
      confirmedAt: new Date(),
    };
    const [row] = before
      ? await tx.update(schema.taxRateSets).set(values).where(eq(schema.taxRateSets.id, before.id)).returning()
      : await tx.insert(schema.taxRateSets).values(values).returning();
    await audit(
      {
        userId,
        action: "accounting.tax.rates",
        entityType: "tax_rate_set",
        entityId: row.id,
        summary: `Confirmed the tax rates for YA ${ya}: ${bands.map((b) => `${pctText(b.ratePct)}${b.upTo === null ? "" : ` to RM ${b.upTo.toLocaleString("en-MY")}`}`).join(", ")}`,
        before: before ?? undefined,
        after: row,
      },
      tx,
    );
    return row;
  });
}

export type BandLine = { from: number; upTo: number | null; ratePct: number; income: number; tax: number };

/** Tax on chargeable income (sen) by the bands (ringgit limits), rounded to the sen in each band. */
export function taxOnIncome(chargeableSen: Sen, bands: RateBand[]): { lines: BandLine[]; taxSen: Sen } {
  const lines: BandLine[] = [];
  let floorSen = 0;
  let taxSen = 0;
  for (const b of bands) {
    const capSen = b.upTo === null ? Infinity : toSen(b.upTo);
    const inBand = Math.max(0, Math.min(chargeableSen, capSen) - floorSen);
    const t = Math.round((inBand * b.ratePct) / 100);
    lines.push({ from: rm(floorSen), upTo: b.upTo, ratePct: b.ratePct, income: rm(inBand), tax: rm(t) });
    taxSen += t;
    if (capSen === Infinity) break;
    floorSen = capSen;
  }
  return { lines, taxSen };
}

/* ───────────────────────────── Account treatments ───────────────────────────── */

export type Treatment = "deductible" | "not_deductible" | "partly_deductible" | "taxable" | "not_taxable";
export const EXPENSE_TREATMENTS: { id: Treatment; label: string }[] = [
  { id: "deductible", label: "Deductible" },
  { id: "not_deductible", label: "Not deductible (add back)" },
  { id: "partly_deductible", label: "Partly deductible" },
];
export const INCOME_TREATMENTS: { id: Treatment; label: string }[] = [
  { id: "taxable", label: "Business income (taxable)" },
  { id: "not_taxable", label: "Not business income (deduct)" },
];
export const TREATMENT_LABELS: Record<Treatment, string> = Object.fromEntries([...EXPENSE_TREATMENTS, ...INCOME_TREATMENTS].map((t) => [t.id, t.label])) as Record<Treatment, string>;

/** Share of an account's amount that is taken out of the profit for tax (0 for fully deductible or taxable). */
function excludedFraction(t: { treatment: Treatment; deductiblePct: string | null }): number {
  if (t.treatment === "not_deductible" || t.treatment === "not_taxable") return 1;
  if (t.treatment === "partly_deductible") return (100 - Number(t.deductiblePct)) / 100;
  return 0;
}

/** Tax expense accounts are added back by the computation itself. */
const isTaxAccount = (a: { type: string; subtype: string }) => a.type === "expense" && a.subtype === "tax";

export async function accountTreatments(yearEnd?: string) {
  const u = alias(schema.users, "u");
  const accounts = await db()
    .select({
      id: schema.accounts.id,
      code: schema.accounts.code,
      name: schema.accounts.name,
      type: schema.accounts.type,
      subtype: schema.accounts.subtype,
      isActive: schema.accounts.isActive,
      treatment: schema.accountTaxTreatments.treatment,
      deductiblePct: schema.accountTaxTreatments.deductiblePct,
      note: schema.accountTaxTreatments.note,
      updatedAt: schema.accountTaxTreatments.updatedAt,
      updatedBy: u.name,
    })
    .from(schema.accounts)
    .leftJoin(schema.accountTaxTreatments, eq(schema.accountTaxTreatments.accountId, schema.accounts.id))
    .leftJoin(u, eq(u.id, schema.accountTaxTreatments.updatedBy))
    .where(inArray(schema.accounts.type, ["income", "expense"]))
    .orderBy(asc(schema.accounts.code));
  const amounts = yearEnd ? await yearAmounts(db(), await yearFor(yearEnd)) : new Map<string, { netSen: Sen; registerSen: Sen }>();
  return accounts.map((a) => {
    const m = amounts.get(a.code);
    return { ...a, automatic: isTaxAccount(a), netSen: m?.netSen ?? 0, registerSen: m?.registerSen ?? 0, residualSen: isTaxAccount(a) ? 0 : (m?.netSen ?? 0) - (m?.registerSen ?? 0) };
  });
}

export type TreatmentInput = { accountCode: string; treatment: Treatment | null; deductiblePct?: number | null; note?: string | null };

/** Sets (or, with a null treatment, clears) the tax treatment of income and expense accounts. */
export async function saveAccountTreatments(userId: string, items: TreatmentInput[]) {
  if (!items.length) throw new TaxError("Nothing to save.");
  return db().transaction(async (tx) => {
    const accounts = await tx.select().from(schema.accounts).where(inArray(schema.accounts.code, items.map((i) => i.accountCode)));
    const byCode = new Map(accounts.map((a) => [a.code, a]));
    const before = await tx.select().from(schema.accountTaxTreatments).where(inArray(schema.accountTaxTreatments.accountId, accounts.map((a) => a.id)));
    const beforeById = new Map(before.map((b) => [b.accountId, b]));
    let changed = 0;
    for (const item of items) {
      const a = byCode.get(item.accountCode);
      if (!a || !isProfitAndLoss(a.type)) throw new TaxError(`Account ${item.accountCode} is not an income or expense account.`);
      if (isTaxAccount(a)) throw new TaxError(`${a.code} ${a.name} is a tax expense account; the computation adds it back itself.`);
      const prev = beforeById.get(a.id);
      if (item.treatment === null) {
        if (prev) {
          await tx.delete(schema.accountTaxTreatments).where(eq(schema.accountTaxTreatments.accountId, a.id));
          changed++;
        }
        continue;
      }
      const allowed = (a.type === "expense" ? EXPENSE_TREATMENTS : INCOME_TREATMENTS).map((t) => t.id);
      if (!allowed.includes(item.treatment)) throw new TaxError(`${a.code} ${a.name}: choose ${a.type === "expense" ? "deductible, not deductible or partly deductible" : "taxable or not taxable"}.`);
      let pct: string | null = null;
      if (item.treatment === "partly_deductible") {
        const p = Number(item.deductiblePct);
        if (!(p > 0 && p < 100)) throw new TaxError(`${a.code} ${a.name}: enter the deductible share, between 0% and 100%.`);
        pct = p.toFixed(2);
      }
      const note = item.note?.trim() || null;
      if (prev && prev.treatment === item.treatment && (prev.deductiblePct === null ? null : Number(prev.deductiblePct).toFixed(2)) === pct && (prev.note ?? null) === note) continue;
      await tx
        .insert(schema.accountTaxTreatments)
        .values({ accountId: a.id, treatment: item.treatment, deductiblePct: pct, note, updatedBy: userId, updatedAt: new Date() })
        .onConflictDoUpdate({ target: schema.accountTaxTreatments.accountId, set: { treatment: item.treatment, deductiblePct: pct, note, updatedBy: userId, updatedAt: new Date() } });
      changed++;
    }
    if (changed) {
      await audit(
        {
          userId,
          action: "accounting.tax.treatments",
          entityType: "account_tax_treatment",
          summary: `Set the tax treatment of ${changed} account(s): ${items
            .map((i) => `${i.accountCode} ${i.treatment === null ? "cleared" : i.treatment === "partly_deductible" ? `${i.deductiblePct}% deductible` : i.treatment.replace("_", " ")}`)
            .join(", ")}`,
          before,
          after: items,
        },
        tx,
      );
    }
    return { changed };
  });
}

/* ───────────────────────────── Capital allowance settings ───────────────────────────── */

export type CategoryAllowanceInput = { caInitialPct: number | null; caAnnualPct: number | null; caQeCap: number | null };

export async function saveCategoryAllowances(userId: string, categoryId: string, input: CategoryAllowanceInput) {
  for (const v of [input.caInitialPct, input.caAnnualPct]) if (v !== null && !(v >= 0 && v <= 100)) throw new TaxError("Allowance rates must be between 0% and 100%.");
  if ((input.caInitialPct === null) !== (input.caAnnualPct === null)) throw new TaxError("Enter both the initial and the annual allowance rate (0 if there is none), or neither.");
  if (input.caInitialPct !== null && input.caInitialPct + input.caAnnualPct! > 100) throw new TaxError("The initial and annual allowance rates together cannot be more than 100%.");
  if (input.caQeCap !== null && !(input.caQeCap > 0)) throw new TaxError("The qualifying expenditure cap must be above zero, or left empty.");
  return db().transaction(async (tx) => {
    const [before] = await tx.select().from(schema.assetCategories).where(eq(schema.assetCategories.id, categoryId)).limit(1);
    if (!before) throw new TaxError("Asset category not found");
    const [row] = await tx
      .update(schema.assetCategories)
      .set({
        caInitialPct: input.caInitialPct === null ? null : input.caInitialPct.toFixed(2),
        caAnnualPct: input.caAnnualPct === null ? null : input.caAnnualPct.toFixed(2),
        caQeCap: input.caQeCap === null ? null : fromSen(toSen(input.caQeCap)),
      })
      .where(eq(schema.assetCategories.id, categoryId))
      .returning();
    await audit(
      {
        userId,
        action: "accounting.tax.category_allowances",
        entityType: "asset_category",
        entityId: categoryId,
        summary: `${row.name}: capital allowance ${row.caInitialPct === null ? "rates cleared" : `IA ${pctText(Number(row.caInitialPct))}, AA ${pctText(Number(row.caAnnualPct))}`}${row.caQeCap ? `, QE capped at RM ${row.caQeCap}` : ""}`,
        before: { caInitialPct: before.caInitialPct, caAnnualPct: before.caAnnualPct, caQeCap: before.caQeCap },
        after: { caInitialPct: row.caInitialPct, caAnnualPct: row.caAnnualPct, caQeCap: row.caQeCap },
      },
      tx,
    );
    return row;
  });
}

export type AssetTaxInput = { taxResidualBf: number | null; taxSmallValue: boolean };

export async function saveAssetTax(userId: string, assetId: string, input: AssetTaxInput) {
  if (input.taxResidualBf !== null && !(input.taxResidualBf >= 0)) throw new TaxError("Residual expenditure cannot be negative.");
  return db().transaction(async (tx) => {
    const [a] = await tx.select().from(schema.fixedAssets).where(eq(schema.fixedAssets.id, assetId)).for("update").limit(1);
    if (!a) throw new TaxError("Asset not found");
    if (input.taxResidualBf !== null && toSen(input.taxResidualBf) > toSen(a.cost)) throw new TaxError("Residual expenditure cannot be more than the asset's cost.");
    const [row] = await tx
      .update(schema.fixedAssets)
      .set({ taxResidualBf: input.taxResidualBf === null ? null : fromSen(toSen(input.taxResidualBf)), taxSmallValue: input.taxSmallValue, updatedAt: new Date() })
      .where(eq(schema.fixedAssets.id, assetId))
      .returning();
    await audit(
      {
        userId,
        action: "accounting.tax.asset",
        entityType: "fixed_asset",
        entityId: assetId,
        summary: `${a.assetNo}: residual expenditure brought forward ${row.taxResidualBf === null ? "not set" : `RM ${row.taxResidualBf}`}; ${row.taxSmallValue ? "claimed" : "not claimed"} as a small value asset`,
        before: { taxResidualBf: a.taxResidualBf, taxSmallValue: a.taxSmallValue },
        after: { taxResidualBf: row.taxResidualBf, taxSmallValue: row.taxSmallValue },
      },
      tx,
    );
    return row;
  });
}

/** Asset categories with their capital allowance rates and how many assets in use (not disposed of or cancelled) they hold. */
export async function categoryAllowances() {
  return db()
    .select({
      id: schema.assetCategories.id,
      name: schema.assetCategories.name,
      isActive: schema.assetCategories.isActive,
      caInitialPct: schema.assetCategories.caInitialPct,
      caAnnualPct: schema.assetCategories.caAnnualPct,
      caQeCap: schema.assetCategories.caQeCap,
      assets: sql<number>`(SELECT COUNT(*)::int FROM fixed_assets fa WHERE fa.category_id = "asset_categories"."id" AND fa.status = 'active')`,
    })
    .from(schema.assetCategories)
    .orderBy(asc(schema.assetCategories.name));
}

/** Assets that can still carry capital allowances (not cancelled), with their tax values. */
export async function assetTaxValues() {
  return db()
    .select({
      id: schema.fixedAssets.id,
      assetNo: schema.fixedAssets.assetNo,
      name: schema.fixedAssets.name,
      category: schema.assetCategories.name,
      acquisitionDate: schema.fixedAssets.acquisitionDate,
      cost: schema.fixedAssets.cost,
      status: schema.fixedAssets.status,
      disposalDate: schema.fixedAssets.disposalDate,
      taxResidualBf: schema.fixedAssets.taxResidualBf,
      taxSmallValue: schema.fixedAssets.taxSmallValue,
    })
    .from(schema.fixedAssets)
    .innerJoin(schema.assetCategories, eq(schema.assetCategories.id, schema.fixedAssets.categoryId))
    .where(ne(schema.fixedAssets.status, "cancelled"))
    .orderBy(asc(schema.fixedAssets.acquisitionDate), asc(schema.fixedAssets.assetNo));
}

/* ───────────────────────────── The computation ───────────────────────────── */

export type TaxIssue = { level: "block" | "warn"; message: string; href?: string };
export type AdjustmentLine = { code: string | null; description: string; basis: "register" | "tax_expense" | "treatment" | "manual"; amount: number };
export type CaAsset = {
  assetId: string;
  assetNo: string;
  name: string;
  category: string;
  acquisitionDate: string;
  disposalDate: string | null;
  cost: number;
  qe: number;
  initialPct: number | null;
  annualPct: number | null;
  residualBf: number | null;
  initial: number;
  annual: number;
  smallValue: number;
  disposalValue: number | null;
  balancingAllowance: number;
  balancingCharge: number;
  residualCf: number;
  note: string | null;
};
export type TaxResult = {
  version: 1;
  yearStart: string;
  yearEnd: string;
  yearOfAssessment: number;
  profit: number;
  addBacks: AdjustmentLine[];
  deductions: AdjustmentLine[];
  adjustedIncome: number;
  ca: {
    assets: CaAsset[];
    initial: number;
    annual: number;
    smallValue: number;
    balancingAllowance: number;
    balancingCharge: number;
    /** This year's allowances: IA + AA + small value + balancing allowances. */
    current: number;
    smallValueQe: number;
  };
  broughtForward: { from: "previous"; computationId: string; yearEnd: string } | { from: "inputs" } | null;
  unabsorbedCaBf: number;
  caAvailable: number;
  caUsed: number;
  unabsorbedCaCf: number;
  statutoryIncome: number;
  lossesBf: number;
  lossesBfUsed: number;
  otherIncome: AdjustmentLine[];
  aggregateIncome: number;
  currentLoss: number;
  currentLossUsed: number;
  otherDeductions: AdjustmentLine[];
  otherDeductionsUsed: number;
  totalIncome: number;
  chargeableIncome: number;
  lossesCf: number;
  rates: { yearOfAssessment: number; bands: RateBand[]; smallValueMax: number | null; smallValueCap: number | null; source: string; confirmedAt: string; confirmedBy: string | null } | null;
  taxBands: BandLine[];
  tax: number | null;
  issues: TaxIssue[];
};

/** The financial year ending on `yearEnd`; refuses a date that is not a year end. */
export async function yearFor(yearEnd: string): Promise<Period> {
  const s = await getSettings("accounting");
  const y = fyFor(yearEnd, s.financialYearStartMonth);
  if (y.end !== yearEnd) throw new TaxError(`${formatDate(yearEnd)} is not the last day of a financial year.`);
  return y;
}

/** The year of assessment whose basis period is the financial year ending on `yearEnd`. */
export const yearOfAssessment = (yearEnd: string) => Number(yearEnd.slice(0, 4));

/** Each income and expense account's movement in the year, and the part posted by the fixed-asset register. */
async function yearAmounts(tx: DbOrTx, y: Period) {
  const [all, other] = await Promise.all([accountBalances(tx, { from: y.start, to: y.end }), accountBalances(tx, { from: y.start, to: y.end, excludeSourceTypes: ASSET_REGISTER_SOURCES })]);
  const otherByCode = new Map(other.map((b) => [b.code, b.netSen]));
  const out = new Map<string, { code: string; name: string; type: string; subtype: string; netSen: Sen; registerSen: Sen }>();
  for (const b of all) if (isProfitAndLoss(b.type)) out.set(b.code, { code: b.code, name: b.name, type: b.type, subtype: b.subtype, netSen: b.netSen, registerSen: b.netSen - (otherByCode.get(b.code) ?? 0) });
  return out;
}

type StoredRow = typeof schema.taxComputations.$inferSelect;

async function currentRow(tx: DbOrTx, yearEnd: string): Promise<StoredRow | null> {
  const [row] = await tx.select().from(schema.taxComputations).where(and(eq(schema.taxComputations.yearEnd, yearEnd), ne(schema.taxComputations.status, "reopened"))).limit(1);
  return row ?? null;
}

/** Works out the computation for the financial year ending `yearEnd` from the ledger, register and settings. */
export async function computeTax(tx: DbOrTx, yearEnd: string, inputs: TaxComputationInputs): Promise<TaxResult> {
  const y = await yearFor(yearEnd);
  const ya = yearOfAssessment(yearEnd);
  const issues: TaxIssue[] = [];

  /* Profit and the adjustments to it. */
  const amounts = await yearAmounts(tx, y);
  const profitSen = -[...amounts.values()].reduce((a, b) => a + b.netSen, 0);
  const treatments = await tx
    .select({ code: schema.accounts.code, treatment: schema.accountTaxTreatments.treatment, deductiblePct: schema.accountTaxTreatments.deductiblePct, note: schema.accountTaxTreatments.note })
    .from(schema.accountTaxTreatments)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.accountTaxTreatments.accountId));
  const treatmentOf = new Map(treatments.map((t) => [t.code, t]));
  const adjustments: (AdjustmentLine & { sen: Sen })[] = [];
  const untreated: string[] = [];
  for (const a of amounts.values()) {
    const label = `${a.code} ${a.name}`;
    if (isTaxAccount(a)) {
      if (a.netSen) adjustments.push({ code: a.code, description: `${label}: tax on the business's income is not deductible`, basis: "tax_expense", amount: 0, sen: a.netSen });
      continue;
    }
    if (a.registerSen) {
      adjustments.push({
        code: a.code,
        description: `${label}: ${a.type === "expense" ? "depreciation and losses on disposal" : "gains on disposal"} posted by the fixed-asset register, replaced by capital allowances`,
        basis: "register",
        amount: 0,
        sen: a.registerSen,
      });
    }
    const residual = a.netSen - a.registerSen;
    if (!residual) continue;
    const t = treatmentOf.get(a.code);
    if (!t) {
      untreated.push(label);
      continue;
    }
    const sen = Math.round(residual * excludedFraction(t));
    if (sen) {
      const how = t.treatment === "partly_deductible" ? `${pctText(Number(t.deductiblePct))} deductible, the rest added back` : TREATMENT_LABELS[t.treatment];
      adjustments.push({ code: a.code, description: `${label}: ${how}${t.note ? ` (${t.note})` : ""}`, basis: "treatment", amount: 0, sen });
    }
  }
  if (untreated.length) {
    issues.push({
      level: "block",
      message: `Set the tax treatment of ${untreated.length} account(s) with activity in the year: ${untreated.join(", ")}.`,
      href: `/accounting/year-end/tax/settings?yearEnd=${yearEnd}`,
    });
  }
  const manual = (inputs.adjustments ?? []).map((m) => ({ ...m, sen: toSen(m.amount) * (m.kind === "add" ? 1 : -1) }));
  for (const m of manual.filter((m) => m.stage === "business")) adjustments.push({ code: null, description: m.description, basis: "manual", amount: 0, sen: m.sen });
  for (const a of adjustments) a.amount = rm(a.sen);
  const strip = ({ sen: _sen, ...rest }: AdjustmentLine & { sen: Sen }) => rest;
  const adjustedSen = profitSen + adjustments.reduce((s, a) => s + a.sen, 0);

  /* Rates. */
  const [rateRow] = await tx
    .select({ rs: schema.taxRateSets, by: schema.users.name })
    .from(schema.taxRateSets)
    .leftJoin(schema.users, eq(schema.users.id, schema.taxRateSets.confirmedBy))
    .where(eq(schema.taxRateSets.yearOfAssessment, ya))
    .limit(1);
  const rates = rateRow
    ? {
        yearOfAssessment: ya,
        bands: rateRow.rs.bands,
        smallValueMax: rateRow.rs.smallValueMax === null ? null : Number(rateRow.rs.smallValueMax),
        smallValueCap: rateRow.rs.smallValueCap === null ? null : Number(rateRow.rs.smallValueCap),
        source: rateRow.rs.source,
        confirmedAt: rateRow.rs.confirmedAt.toISOString(),
        confirmedBy: rateRow.by,
      }
    : null;
  if (!rates) issues.push({ level: "block", message: `No tax rates are confirmed for YA ${ya}. Enter them, with their source, in the tax settings.`, href: "/accounting/year-end/tax/settings" });

  /* Amounts brought forward. */
  const prevEnd = addDays(y.start, -1);
  const finals = await tx.select().from(schema.taxComputations).where(eq(schema.taxComputations.status, "final")).orderBy(asc(schema.taxComputations.yearEnd));
  const previous = finals.find((f) => f.yearEnd === prevEnd) ?? null;
  const earlier = finals.filter((f) => f.yearEnd < y.start);
  const later = finals.filter((f) => f.yearEnd > yearEnd);
  let broughtForward: TaxResult["broughtForward"] = null;
  let lossesBfSen = 0;
  let unabsorbedBfSen = 0;
  const residualFromPrevious = new Map<string, Sen>();
  if (previous) {
    const pr = previous.result as TaxResult;
    broughtForward = { from: "previous", computationId: previous.id, yearEnd: previous.yearEnd };
    lossesBfSen = toSen(pr.lossesCf);
    unabsorbedBfSen = toSen(pr.unabsorbedCaCf);
    for (const a of pr.ca.assets) residualFromPrevious.set(a.assetId, toSen(a.residualCf));
  } else if (earlier.length) {
    issues.push({ level: "block", message: `Finalise the tax computation for the financial year ended ${formatDate(prevEnd)} first: amounts are carried forward from it.`, href: `/accounting/year-end/tax?yearEnd=${prevEnd}` });
  } else {
    broughtForward = { from: "inputs" };
    if (inputs.lossesBf == null || inputs.unabsorbedCaBf == null) {
      issues.push({ level: "block", message: "This is the first tax computation in the ERP: enter the business losses and unabsorbed capital allowances brought forward from the tax agent's last computation (0 if there are none)." });
    }
    lossesBfSen = toSen(inputs.lossesBf ?? 0);
    unabsorbedBfSen = toSen(inputs.unabsorbedCaBf ?? 0);
  }
  if (later.length) issues.push({ level: "block", message: `The tax computation for the year ended ${formatDate(later[0].yearEnd)} is already final. Reopen it before finalising an earlier year.` });

  /* Capital allowances. */
  const assets = await tx
    .select({ a: schema.fixedAssets, c: schema.assetCategories })
    .from(schema.fixedAssets)
    .innerJoin(schema.assetCategories, eq(schema.assetCategories.id, schema.fixedAssets.categoryId))
    .where(and(ne(schema.fixedAssets.status, "cancelled"), sql`${schema.fixedAssets.acquisitionDate} <= ${y.end}`, sql`(${schema.fixedAssets.disposalDate} IS NULL OR ${schema.fixedAssets.disposalDate} >= ${y.start})`))
    .orderBy(asc(schema.fixedAssets.acquisitionDate), asc(schema.fixedAssets.assetNo));
  const caAssets: CaAsset[] = [];
  const noRates = new Set<string>();
  const noResidual: string[] = [];
  let svQeSen = 0;
  for (const { a, c } of assets) {
    const costSen = toSen(a.cost);
    const qeSen = c.caQeCap === null ? costSen : Math.min(costSen, toSen(c.caQeCap));
    const ia = c.caInitialPct === null ? null : Number(c.caInitialPct);
    const aa = c.caAnnualPct === null ? null : Number(c.caAnnualPct);
    const isNew = a.acquisitionDate >= y.start;
    const disposed = !!a.disposalDate && a.disposalDate <= y.end;
    const notes: string[] = [];
    if (qeSen < costSen) notes.push(`QE capped at RM ${fromSen(qeSen)}`);
    let residualBf: Sen | null = null;
    if (!isNew) {
      if (residualFromPrevious.has(a.id)) residualBf = residualFromPrevious.get(a.id)!;
      else if (a.taxResidualBf !== null) residualBf = toSen(a.taxResidualBf);
      else noResidual.push(a.assetNo);
    }
    const row: CaAsset = {
      assetId: a.id,
      assetNo: a.assetNo,
      name: a.name,
      category: c.name,
      acquisitionDate: a.acquisitionDate,
      disposalDate: disposed ? a.disposalDate : null,
      cost: rm(costSen),
      qe: rm(qeSen),
      initialPct: ia,
      annualPct: aa,
      residualBf: residualBf === null ? null : rm(residualBf),
      initial: 0,
      annual: 0,
      smallValue: 0,
      disposalValue: null,
      balancingAllowance: 0,
      balancingCharge: 0,
      residualCf: 0,
      note: null,
    };
    const before = isNew ? qeSen : (residualBf ?? 0);
    if (disposed) {
      const dvSen = toSen(a.disposalProceeds ?? 0);
      row.disposalValue = rm(dvSen);
      if (dvSen < before) row.balancingAllowance = rm(before - dvSen);
      else row.balancingCharge = rm(Math.min(dvSen - before, qeSen - before));
      notes.push("disposed of in the year: no initial or annual allowance");
      if (a.disposalDate! < addDays(a.acquisitionDate, 730)) {
        issues.push({ level: "warn", message: `${a.assetNo} ${a.name} was disposed of within two years of purchase. Allowances on an asset disposed of so soon may be withdrawn; check with the tax agent.` });
      }
    } else if (isNew) {
      let small = false;
      if (a.taxSmallValue) {
        if (!rates) notes.push("small value asset: no rates confirmed for the year");
        else if (rates.smallValueMax !== null && costSen > toSen(rates.smallValueMax)) {
          issues.push({ level: "warn", message: `${a.assetNo} costs more than RM ${rates.smallValueMax.toLocaleString("en-MY")}, the limit for a small value asset, so it gets normal allowances.` });
        } else if (rates.smallValueCap !== null && svQeSen + qeSen > toSen(rates.smallValueCap)) {
          issues.push({ level: "warn", message: `${a.assetNo} would take small value assets in the year over RM ${rates.smallValueCap.toLocaleString("en-MY")}, so it gets normal allowances.` });
        } else small = true;
      }
      if (small) {
        svQeSen += qeSen;
        row.smallValue = rm(qeSen);
        notes.push("small value asset: 100% special allowance");
      } else if (ia === null || aa === null) {
        noRates.add(c.name);
      } else {
        const iaSen = Math.round((qeSen * ia) / 100);
        const aaSen = Math.min(Math.round((qeSen * aa) / 100), qeSen - iaSen);
        row.initial = rm(iaSen);
        row.annual = rm(aaSen);
        row.residualCf = rm(qeSen - iaSen - aaSen);
      }
    } else if (residualBf !== null) {
      if (residualBf > 0 && aa === null) noRates.add(c.name);
      const aaSen = aa === null ? 0 : Math.min(Math.round((qeSen * aa) / 100), residualBf);
      row.annual = rm(aaSen);
      row.residualCf = rm(residualBf - aaSen);
    }
    row.note = notes.length ? notes.join("; ") : null;
    caAssets.push(row);
  }
  if (noRates.size) issues.push({ level: "block", message: `Set the capital allowance rates for the asset categor${noRates.size > 1 ? "ies" : "y"} ${[...noRates].join(", ")}.`, href: "/accounting/year-end/tax/settings#allowances" });
  if (noResidual.length) {
    issues.push({
      level: "block",
      message: `Enter the residual expenditure brought forward (from the tax agent's last computation) for ${noResidual.join(", ")}, bought before this year.`,
      href: "/accounting/year-end/tax/settings#assets",
    });
  }
  const sum = (f: (a: CaAsset) => number) => caAssets.reduce((s, a) => s + toSen(f(a)), 0);
  const iaSen = sum((a) => a.initial);
  const aaSen = sum((a) => a.annual);
  const svSen = sum((a) => a.smallValue);
  const baSen = sum((a) => a.balancingAllowance);
  const bcSen = sum((a) => a.balancingCharge);
  const caCurrentSen = iaSen + aaSen + svSen + baSen;

  /* Statutory, aggregate and chargeable income. */
  const incomeSen = Math.max(adjustedSen, 0) + bcSen;
  const caAvailableSen = caCurrentSen + unabsorbedBfSen;
  const caUsedSen = Math.min(caAvailableSen, incomeSen);
  const statutorySen = incomeSen - caUsedSen;
  const lossesBfUsedSen = Math.min(lossesBfSen, statutorySen);
  const otherIncome = manual.filter((m) => m.stage === "total" && m.kind === "add");
  const otherDeductions = manual.filter((m) => m.stage === "total" && m.kind === "deduct");
  const aggregateSen = statutorySen - lossesBfUsedSen + otherIncome.reduce((s, m) => s + m.sen, 0);
  const currentLossSen = Math.max(-adjustedSen, 0);
  const currentLossUsedSen = Math.min(currentLossSen, aggregateSen);
  const afterLossSen = aggregateSen - currentLossUsedSen;
  const deductionsSen = -otherDeductions.reduce((s, m) => s + m.sen, 0);
  const deductionsUsedSen = Math.min(deductionsSen, afterLossSen);
  const totalSen = afterLossSen - deductionsUsedSen;
  if (deductionsUsedSen < deductionsSen) issues.push({ level: "warn", message: "Other deductions are more than the income left for them; only part is used and the rest is not carried forward." });
  const chargeableSen = Math.max(totalSen, 0);
  const tax = rates ? taxOnIncome(chargeableSen, rates.bands) : null;

  return {
    version: 1,
    yearStart: y.start,
    yearEnd: y.end,
    yearOfAssessment: ya,
    profit: rm(profitSen),
    addBacks: adjustments.filter((a) => a.sen > 0).map(strip),
    deductions: adjustments.filter((a) => a.sen < 0).map(strip),
    adjustedIncome: rm(adjustedSen),
    ca: { assets: caAssets, initial: rm(iaSen), annual: rm(aaSen), smallValue: rm(svSen), balancingAllowance: rm(baSen), balancingCharge: rm(bcSen), current: rm(caCurrentSen), smallValueQe: rm(svQeSen) },
    broughtForward,
    unabsorbedCaBf: rm(unabsorbedBfSen),
    caAvailable: rm(caAvailableSen),
    caUsed: rm(caUsedSen),
    unabsorbedCaCf: rm(caAvailableSen - caUsedSen),
    statutoryIncome: rm(statutorySen),
    lossesBf: rm(lossesBfSen),
    lossesBfUsed: rm(lossesBfUsedSen),
    otherIncome: otherIncome.map((m) => ({ code: null, description: m.description, basis: "manual" as const, amount: rm(m.sen) })),
    aggregateIncome: rm(aggregateSen),
    currentLoss: rm(currentLossSen),
    currentLossUsed: rm(currentLossUsedSen),
    otherDeductions: otherDeductions.map((m) => ({ code: null, description: m.description, basis: "manual" as const, amount: rm(-m.sen) })),
    otherDeductionsUsed: rm(deductionsUsedSen),
    totalIncome: rm(totalSen),
    chargeableIncome: rm(chargeableSen),
    lossesCf: rm(lossesBfSen - lossesBfUsedSen + currentLossSen - currentLossUsedSen),
    rates,
    taxBands: tax?.lines ?? [],
    tax: tax ? rm(tax.taxSen) : null,
    issues,
  };
}

/* ───────────────────────────── Drafts, finalising and reopening ───────────────────────────── */

const EMPTY_INPUTS: TaxComputationInputs = { adjustments: [] };

/** The computation for a financial year: the stored result if it is final, otherwise worked out now. */
export async function taxComputation(yearEnd: string) {
  const y = await yearFor(yearEnd);
  const conn = db();
  const row = await currentRow(conn, yearEnd);
  const u = alias(schema.users, "u");
  const history = await conn
    .select({ id: schema.taxComputations.id, status: schema.taxComputations.status, finalisedAt: schema.taxComputations.finalisedAt, reopenedAt: schema.taxComputations.reopenedAt, reopenReason: schema.taxComputations.reopenReason, tax: schema.taxComputations.tax, reopenedBy: u.name })
    .from(schema.taxComputations)
    .leftJoin(u, eq(u.id, schema.taxComputations.reopenedBy))
    .where(and(eq(schema.taxComputations.yearEnd, yearEnd), eq(schema.taxComputations.status, "reopened")))
    .orderBy(desc(schema.taxComputations.reopenedAt));
  const inputs = row?.inputs ?? EMPTY_INPUTS;
  const final = row?.status === "final";
  const result = final ? (row!.result as TaxResult) : await computeTax(conn, yearEnd, inputs);
  const closed = await yearClosed(conn, yearEnd);
  const extra: TaxIssue[] = [];
  if (!final && !closed) extra.push({ level: "block", message: "Close the financial year before finalising its tax computation, so the profit cannot change.", href: "/accounting/year-end" });
  let profitNow: number | null = null;
  if (final) {
    const amounts = await yearAmounts(conn, y);
    profitNow = rm(-[...amounts.values()].reduce((a, b) => a + b.netSen, 0));
    if (toSen(profitNow) !== toSen(result.profit)) {
      extra.push({ level: "warn", message: `The profit in the accounts is now RM ${profitNow.toLocaleString("en-MY", { minimumFractionDigits: 2 })}; this final computation used RM ${result.profit.toLocaleString("en-MY", { minimumFractionDigits: 2 })}. Reopen it to work it out again.` });
    }
  }
  const people = row ? await names(conn, [row.finalisedBy, row.createdBy]) : new Map<string, string>();
  const [latestFinal] = await conn.select({ id: schema.taxComputations.id }).from(schema.taxComputations).where(eq(schema.taxComputations.status, "final")).orderBy(desc(schema.taxComputations.yearEnd)).limit(1);
  const issues = [...result.issues, ...extra];
  return {
    year: y,
    yearOfAssessment: yearOfAssessment(yearEnd),
    record: row
      ? { id: row.id, status: row.status, finalisedAt: row.finalisedAt, finalisedBy: row.finalisedBy ? (people.get(row.finalisedBy) ?? null) : null, updatedAt: row.updatedAt }
      : null,
    inputs,
    result,
    issues,
    yearClosed: closed,
    canFinalise: !final && issues.every((i) => i.level !== "block"),
    canReopen: final && latestFinal?.id === row!.id,
    history,
  };
}

async function names(tx: DbOrTx, ids: (string | null)[]) {
  const list = ids.filter((x): x is string => !!x);
  if (!list.length) return new Map<string, string>();
  const rows = await tx.select({ id: schema.users.id, name: schema.users.name }).from(schema.users).where(inArray(schema.users.id, list));
  return new Map(rows.map((r) => [r.id, r.name]));
}

async function yearClosed(tx: DbOrTx, yearEnd: string) {
  const r = await tx.execute(sql`SELECT 1 FROM financial_year_closes WHERE year_end = ${yearEnd} AND reopened_at IS NULL LIMIT 1`);
  return r.rows.length > 0;
}

const MAX_AMOUNT = 100_000_000_000;

/** Checks the hand-entered inputs and gives each adjustment an id. */
export function cleanInputs(inputs: TaxComputationInputs): TaxComputationInputs {
  const adjustments: TaxAdjustment[] = (inputs.adjustments ?? []).map((a) => {
    const description = String(a.description ?? "").trim();
    if (!description) throw new TaxError("Describe each adjustment.");
    if (description.length > 200) throw new TaxError("Keep each adjustment's description under 200 characters.");
    if (a.kind !== "add" && a.kind !== "deduct") throw new TaxError("Each adjustment adds or deducts.");
    if (a.stage !== "business" && a.stage !== "total") throw new TaxError("Each adjustment is made to the business income or to the total income.");
    const amount = Number(a.amount);
    if (!(amount > 0 && amount < MAX_AMOUNT)) throw new TaxError(`Enter an amount above zero for "${description}".`);
    return { id: typeof a.id === "string" && /^[0-9a-f-]{36}$/.test(a.id) ? a.id : randomUUID(), description, kind: a.kind, stage: a.stage, amount: rm(toSen(amount)) };
  });
  if (adjustments.length > 100) throw new TaxError("Enter no more than 100 adjustments.");
  const bf = (v: number | null | undefined, what: string) => {
    if (v === null || v === undefined || (typeof v === "string" && v === "")) return null;
    const n = Number(v);
    if (!(n >= 0 && n < MAX_AMOUNT)) throw new TaxError(`${what} cannot be negative.`);
    return rm(toSen(n));
  };
  const note = inputs.note?.trim() || null;
  if (note && note.length > 2000) throw new TaxError("Keep the note under 2,000 characters.");
  return { adjustments, lossesBf: bf(inputs.lossesBf, "Losses brought forward"), unabsorbedCaBf: bf(inputs.unabsorbedCaBf, "Unabsorbed capital allowances brought forward"), note };
}

/** Saves the draft's inputs, starting the draft if there is none. A final computation must be reopened first. */
export async function saveTaxInputs(userId: string, yearEnd: string, raw: TaxComputationInputs) {
  await yearFor(yearEnd);
  const inputs = cleanInputs(raw);
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('tax_computation'))`);
    const row = await currentRow(tx, yearEnd);
    if (row?.status === "final") throw new TaxError("This tax computation is final. Reopen it to change it.");
    const saved = row
      ? (await tx.update(schema.taxComputations).set({ inputs, updatedAt: new Date() }).where(eq(schema.taxComputations.id, row.id)).returning())[0]
      : (await tx.insert(schema.taxComputations).values({ yearEnd, yearOfAssessment: yearOfAssessment(yearEnd), inputs, createdBy: userId }).returning())[0];
    await audit(
      {
        userId,
        action: "accounting.tax.save",
        entityType: "tax_computation",
        entityId: saved.id,
        summary: `Saved the draft tax computation for the year ended ${formatDate(yearEnd)} (YA ${saved.yearOfAssessment}): ${inputs.adjustments.length} adjustment(s)${inputs.lossesBf !== null ? `, losses b/f RM ${inputs.lossesBf}` : ""}${inputs.unabsorbedCaBf !== null ? `, unabsorbed allowances b/f RM ${inputs.unabsorbedCaBf}` : ""}`,
        before: row?.inputs,
        after: inputs,
      },
      tx,
    );
    return saved;
  });
}

export async function finaliseTaxComputation(userId: string, yearEnd: string) {
  await yearFor(yearEnd);
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('tax_computation'))`);
    // The close takes this lock; holding it keeps the year from being reopened while this runs.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('financial_year_close'))`);
    let row = await currentRow(tx, yearEnd);
    if (row?.status === "final") throw new TaxError("This tax computation is already final.");
    if (!(await yearClosed(tx, yearEnd))) throw new TaxError("Close the financial year before finalising its tax computation, so the profit cannot change.");
    if (!row) row = (await tx.insert(schema.taxComputations).values({ yearEnd, yearOfAssessment: yearOfAssessment(yearEnd), inputs: EMPTY_INPUTS, createdBy: userId }).returning())[0];
    const result = await computeTax(tx, yearEnd, row.inputs);
    const blocking = result.issues.filter((i) => i.level === "block");
    if (blocking.length) throw new TaxError(blocking.map((i) => i.message).join(" "));
    const [saved] = await tx
      .update(schema.taxComputations)
      .set({
        status: "final",
        result,
        chargeableIncome: fromSen(toSen(result.chargeableIncome)),
        tax: fromSen(toSen(result.tax!)),
        finalisedBy: userId,
        finalisedAt: new Date(),
        updatedAt: new Date(),
      })
      .where(and(eq(schema.taxComputations.id, row.id), eq(schema.taxComputations.status, "draft")))
      .returning();
    await audit(
      {
        userId,
        action: "accounting.tax.finalise",
        entityType: "tax_computation",
        entityId: saved.id,
        summary: `Finalised the tax computation for the year ended ${formatDate(yearEnd)} (YA ${saved.yearOfAssessment}): chargeable income RM ${saved.chargeableIncome}, tax RM ${saved.tax}`,
        after: { chargeableIncome: saved.chargeableIncome, tax: saved.tax, inputs: saved.inputs },
      },
      tx,
    );
    return saved;
  });
}

/** Reopens the latest final computation: it is kept, marked reopened, and a new draft starts from its inputs. */
export async function reopenTaxComputation(userId: string, id: string, reason: string) {
  const why = reason.trim();
  if (why.length < 5) throw new TaxError("Give the reason for reopening the tax computation.");
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('tax_computation'))`);
    const [row] = await tx.select().from(schema.taxComputations).where(eq(schema.taxComputations.id, id)).for("update").limit(1);
    if (!row) throw new TaxError("Tax computation not found");
    if (row.status !== "final") throw new TaxError("Only a final tax computation can be reopened.");
    const [laterFinal] = await tx
      .select({ yearEnd: schema.taxComputations.yearEnd })
      .from(schema.taxComputations)
      .where(and(eq(schema.taxComputations.status, "final"), sql`${schema.taxComputations.yearEnd} > ${row.yearEnd}`))
      .limit(1);
    if (laterFinal) throw new TaxError(`Reopen the computation for the year ended ${formatDate(laterFinal.yearEnd)} first; it carries amounts forward from this one.`);
    const [reopened] = await tx.update(schema.taxComputations).set({ status: "reopened", reopenedBy: userId, reopenedAt: new Date(), reopenReason: why }).where(eq(schema.taxComputations.id, id)).returning();
    const [draft] = await tx.insert(schema.taxComputations).values({ yearEnd: row.yearEnd, yearOfAssessment: row.yearOfAssessment, inputs: row.inputs, createdBy: userId }).returning();
    await audit(
      {
        userId,
        action: "accounting.tax.reopen",
        entityType: "tax_computation",
        entityId: id,
        summary: `Reopened the tax computation for the year ended ${formatDate(row.yearEnd)} (YA ${row.yearOfAssessment}; tax RM ${row.tax}). Reason: ${why}`,
        before: { status: "final", tax: row.tax, chargeableIncome: row.chargeableIncome },
        after: { status: "reopened", draftId: draft.id },
      },
      tx,
    );
    return { reopened, draft };
  });
}

/* ───────────────────────────── Report document ───────────────────────────── */

export function taxComputationDoc(c: Awaited<ReturnType<typeof taxComputation>>): ReportDoc {
  const r = c.result;
  const status = c.record?.status === "final" ? "Final" : "Draft";
  type Row = { item: string; detail: string; amount: number | null; kind?: "total" | "heading" };
  const rows: Row[] = [];
  const push = (item: string, amount: number | null, detail = "", kind?: Row["kind"]) => rows.push({ item, detail, amount, kind });
  push("Net profit per the accounts", r.profit, `Financial year ${formatDate(r.yearStart)} – ${formatDate(r.yearEnd)}`, "total");
  if (r.addBacks.length) push("Add:", null, "", "heading");
  for (const a of r.addBacks) push(`  ${a.description}`, a.amount, basisLabel(a.basis));
  if (r.deductions.length) push("Less:", null, "", "heading");
  for (const a of r.deductions) push(`  ${a.description}`, a.amount, basisLabel(a.basis));
  push(r.adjustedIncome >= 0 ? "Adjusted income of the business" : "Adjusted loss of the business", r.adjustedIncome, "", "total");
  if (r.ca.balancingCharge) push("Add: balancing charges", r.ca.balancingCharge, "Capital allowance schedule");
  push("Capital allowances for the year", -r.ca.current, `IA ${fmt(r.ca.initial)}, AA ${fmt(r.ca.annual)}, small value ${fmt(r.ca.smallValue)}, balancing allowances ${fmt(r.ca.balancingAllowance)}`);
  push("Unabsorbed capital allowances brought forward", -r.unabsorbedCaBf, bfLabel(r));
  push("Capital allowances used (restricted to the income)", -r.caUsed, `Unabsorbed carried forward ${fmt(r.unabsorbedCaCf)}`);
  push("Statutory income of the business", r.statutoryIncome, "", "total");
  push("Less: business losses brought forward", -r.lossesBfUsed, `Brought forward ${fmt(r.lossesBf)}${r.broughtForward ? `, ${bfLabel(r)}` : ""}`);
  for (const o of r.otherIncome) push(`Add: ${o.description}`, o.amount, "Other statutory income (entered)");
  push("Aggregate income", r.aggregateIncome, "", "total");
  if (r.currentLoss) push("Less: business loss of the year", -r.currentLossUsed, `Loss ${fmt(r.currentLoss)}`);
  for (const d of r.otherDeductions) push(`Less: ${d.description}`, -d.amount, "Deduction from total income (entered)");
  push("Chargeable income", r.chargeableIncome, "", "total");
  for (const b of r.taxBands) push(`  ${pctText(b.ratePct)} on ${b.upTo === null ? `income above ${fmt(b.from)}` : `${fmt(b.from)} to ${fmt(b.upTo)}`}`, b.tax, `On ${fmt(b.income)}`);
  push("Tax", r.tax, r.rates ? `Rates confirmed${r.rates.confirmedBy ? ` by ${r.rates.confirmedBy}` : ""} on ${formatDateTime(r.rates.confirmedAt)}` : "No rates confirmed", "total");
  push("Business losses carried forward", r.lossesCf);
  push("Unabsorbed capital allowances carried forward", r.unabsorbedCaCf);

  const caRows = r.ca.assets.map((a) => ({
    asset: `${a.assetNo} ${a.name}`,
    qe: a.qe,
    residualBf: a.residualBf,
    allowances: a.initial + a.annual + a.smallValue,
    ba: a.balancingAllowance || null,
    bc: a.balancingCharge || null,
    residualCf: a.residualCf,
  }));
  const caTotal = (k: keyof CaAsset) => r.ca.assets.reduce((s, a) => s + toSen((a[k] as number | null) ?? 0), 0) / 100;
  if (caRows.length) {
    caRows.push({ asset: "Total", qe: caTotal("qe"), residualBf: caTotal("residualBf"), allowances: rm(toSen(r.ca.initial) + toSen(r.ca.annual) + toSen(r.ca.smallValue)), ba: r.ca.balancingAllowance, bc: r.ca.balancingCharge, residualCf: caTotal("residualCf"), kind: "total" } as (typeof caRows)[number]);
  }
  return {
    title: "Tax computation",
    subtitle: `Year of assessment ${r.yearOfAssessment} · basis period ${formatDate(r.yearStart)} – ${formatDate(r.yearEnd)} · ${status}`,
    meta: [
      { label: "Status", value: c.record?.status === "final" ? `Final${c.record.finalisedBy ? `, by ${c.record.finalisedBy}` : ""}${c.record.finalisedAt ? ` on ${formatDateTime(c.record.finalisedAt)}` : ""}` : "Draft, worked out from the current ledger and settings" },
      { label: "Rates", value: r.rates ? r.rates.bands.map((b) => `${pctText(b.ratePct)}${b.upTo === null ? "" : ` to RM ${b.upTo.toLocaleString("en-MY")}`}`).join(", ") : "Not confirmed" },
      { label: "Rate source", value: r.rates?.source ?? "—" },
      { label: "Generated", value: formatDateTime(new Date()) },
    ],
    kpis: [
      { label: "Net profit per accounts", value: r.profit, format: "money" },
      { label: "Adjusted income", value: r.adjustedIncome, format: "money" },
      { label: "Capital allowances used", value: r.caUsed, format: "money" },
      { label: "Chargeable income", value: r.chargeableIncome, format: "money" },
      { label: "Tax", value: r.tax, format: "money" },
    ],
    sheets: [
      {
        name: "Tax computation",
        columns: [
          { key: "item", label: "Item" },
          { key: "detail", label: "Basis" },
          { key: "amount", label: "RM", format: "money" },
        ],
        rows,
        pdfRows: 200,
      },
      {
        name: "Capital allowances",
        columns: [
          { key: "asset", label: "Asset" },
          { key: "qe", label: "Qualifying expenditure", format: "money" },
          { key: "residualBf", label: "Residual b/f", format: "money" },
          { key: "allowances", label: "IA, AA and special", format: "money" },
          { key: "ba", label: "Balancing allowance", format: "money" },
          { key: "bc", label: "Balancing charge", format: "money" },
          { key: "residualCf", label: "Residual c/f", format: "money" },
        ],
        rows: caRows,
        pdfRows: 200,
        note: "Residual b/f is empty for assets bought in the year. A balancing charge is no more than the allowances already claimed.",
      },
      {
        name: "Capital allowance detail",
        columns: [
          { key: "assetNo", label: "Asset no." },
          { key: "name", label: "Asset" },
          { key: "category", label: "Category" },
          { key: "acquisitionDate", label: "Acquired", format: "date" },
          { key: "disposalDate", label: "Disposed of", format: "date" },
          { key: "cost", label: "Cost", format: "money" },
          { key: "qe", label: "QE", format: "money" },
          { key: "initialPct", label: "IA %", format: "number" },
          { key: "annualPct", label: "AA %", format: "number" },
          { key: "initial", label: "IA", format: "money" },
          { key: "annual", label: "AA", format: "money" },
          { key: "smallValue", label: "Small value", format: "money" },
          { key: "disposalValue", label: "Disposal value", format: "money" },
          { key: "note", label: "Note" },
        ],
        rows: r.ca.assets,
        pdfRows: 0,
      },
      ...(c.issues.length
        ? [
            {
              name: "Open points",
              columns: [
                { key: "level", label: "Level" },
                { key: "message", label: "Point" },
              ],
              rows: c.issues.map((i) => ({ level: i.level === "block" ? "Must be resolved" : "Check", message: i.message })),
              pdfRows: 50,
            },
          ]
        : []),
    ],
    notes: [
      "Prepared from the ERP's management ledger and fixed-asset register for the tax agent's review. The tax return is the tax agent's; this schedule supports it.",
      "Tax rates, the tax treatment of each account and capital allowance rates are as confirmed by the user, with the sources shown; the ERP does not supply rates of its own.",
      "Depreciation, and gains or losses on disposal posted by the fixed-asset register, are taken out of the profit and replaced by capital allowances. Tax expense is added back.",
      "Unabsorbed capital allowances are restricted to the statutory income of the business and carried forward. Losses brought forward are set against the statutory income of the business; time limits on carrying losses forward are not applied here.",
      "Small value assets: each up to the year's limit, and no more than the year's total; assets over the total get normal allowances. Assets on hire purchase or with a life of two years or less do not qualify and must not be marked as small value assets.",
    ],
  };
}

const fmt = (n: number) => `RM ${n.toLocaleString("en-MY", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const basisLabel = (b: AdjustmentLine["basis"]) => ({ register: "Fixed-asset register", tax_expense: "Tax expense", treatment: "Account treatment", manual: "Entered by hand" })[b];
const bfLabel = (r: TaxResult) =>
  r.broughtForward?.from === "previous" ? `from the final computation for the year ended ${formatDate(r.broughtForward.yearEnd)}` : r.broughtForward?.from === "inputs" ? "entered from the tax agent's last computation" : "not available";

/** The financial years to choose from (latest first), the selected one (by default the latest that has ended) and each year's computation status. */
export async function taxYearOptions(selected?: string) {
  const [years, rows] = await Promise.all([
    financialYears(),
    db().select({ yearEnd: schema.taxComputations.yearEnd, status: schema.taxComputations.status }).from(schema.taxComputations).where(ne(schema.taxComputations.status, "reopened")),
  ]);
  const today = localDate();
  const year = years.find((y) => y.end === selected) ?? years.find((y) => y.end < today) ?? years[0];
  const status = new Map(rows.map((r) => [r.yearEnd, r.status]));
  return { years: years.map((y) => ({ ...y, status: status.get(y.end) ?? null })), year };
}
