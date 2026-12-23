/**
 * Fixed asset schedule for a financial year: cost and accumulated depreciation brought forward, additions,
 * depreciation charged, disposals and the amounts carried forward, by category and by asset, with the totals
 * compared to the ledger's cost and accumulated depreciation accounts at the year end.
 *
 * The register is the source: additions by acquisition date, disposals by disposal date, depreciation by the
 * month each charge covers (runs and the catch-up charged on disposal). Depreciation charged before an asset
 * entered the register (its opening accumulated depreciation) is brought forward for an asset held at the start
 * of the year, and counted in the year's charge for one added in the year. Cancelled assets are left out.
 */
import { and, eq, inArray, ne, sql } from "drizzle-orm";
import { alias } from "drizzle-orm/pg-core";
import { db, schema } from "@/lib/db";
import { formatDate, type Period } from "@/lib/dates";
import { toSen, type Sen } from "@/lib/money";
import type { ReportDoc } from "@/lib/export";
import { accountBalances } from "./ledger";
import { firstOfMonth } from "./fixed-assets";

export type ScheduleRow = {
  assetId: string;
  assetNo: string;
  name: string;
  category: string;
  acquisitionDate: string;
  disposalDate: string | null;
  costBf: number;
  additions: number;
  disposals: number;
  costCf: number;
  accBf: number;
  charge: number;
  eliminated: number;
  accCf: number;
  nbvCf: number;
  proceeds: number | null;
  gainLoss: number | null;
};

type Totals = Omit<ScheduleRow, "assetId" | "assetNo" | "name" | "category" | "acquisitionDate" | "disposalDate" | "proceeds" | "gainLoss">;
const KEYS = ["costBf", "additions", "disposals", "costCf", "accBf", "charge", "eliminated", "accCf", "nbvCf"] as const;

export async function fixedAssetSchedule(y: Period) {
  const startMonth = firstOfMonth(y.start);
  const endMonth = firstOfMonth(y.end);
  const cost = alias(schema.accounts, "cost");
  const acc = alias(schema.accounts, "acc");
  const assets = await db()
    .select({ a: schema.fixedAssets, category: schema.assetCategories.name, costCode: cost.code, accCode: acc.code })
    .from(schema.fixedAssets)
    .innerJoin(schema.assetCategories, eq(schema.assetCategories.id, schema.fixedAssets.categoryId))
    .innerJoin(cost, eq(cost.id, schema.assetCategories.costAccountId))
    .innerJoin(acc, eq(acc.id, schema.assetCategories.accumulatedAccountId))
    .where(and(ne(schema.fixedAssets.status, "cancelled"), sql`${schema.fixedAssets.acquisitionDate} <= ${y.end}`, sql`(${schema.fixedAssets.disposalDate} IS NULL OR ${schema.fixedAssets.disposalDate} >= ${y.start})`))
    .orderBy(schema.assetCategories.name, schema.fixedAssets.assetNo);
  const ids = assets.map((x) => x.a.id);
  const charges = ids.length
    ? await db()
        .select({
          assetId: schema.depreciationLines.assetId,
          before: sql<string>`COALESCE(SUM(${schema.depreciationLines.amount}) FILTER (WHERE ${schema.depreciationLines.throughPeriod} < ${startMonth}), 0)`,
          inYear: sql<string>`COALESCE(SUM(${schema.depreciationLines.amount}) FILTER (WHERE ${schema.depreciationLines.throughPeriod} BETWEEN ${startMonth} AND ${endMonth}), 0)`,
        })
        .from(schema.depreciationLines)
        .where(and(inArray(schema.depreciationLines.assetId, ids), eq(schema.depreciationLines.isActive, true)))
        .groupBy(schema.depreciationLines.assetId)
    : [];
  const chargeOf = new Map(charges.map((c) => [c.assetId, { before: toSen(c.before), inYear: toSen(c.inYear) }]));

  const rows: ScheduleRow[] = [];
  const costCodes = new Set<string>();
  const accCodes = new Set<string>();
  for (const { a, category, costCode, accCode } of assets) {
    costCodes.add(costCode);
    accCodes.add(accCode);
    const c = chargeOf.get(a.id) ?? { before: 0, inYear: 0 };
    const costSen = toSen(a.cost);
    const opening = toSen(a.openingAccumulated);
    const held = a.acquisitionDate < y.start;
    const disposed = !!a.disposalDate && a.disposalDate <= y.end;
    const costBf = held ? costSen : 0;
    const additions = held ? 0 : costSen;
    const accBf = held ? opening + c.before : 0;
    const charge = held ? c.inYear : opening + c.before + c.inYear;
    const disposals = disposed ? costSen : 0;
    const eliminated = disposed ? accBf + charge : 0;
    const costCf = costBf + additions - disposals;
    const accCf = accBf + charge - eliminated;
    const proceeds = disposed ? toSen(a.disposalProceeds ?? 0) : null;
    rows.push({
      assetId: a.id,
      assetNo: a.assetNo,
      name: a.name,
      category,
      acquisitionDate: a.acquisitionDate,
      disposalDate: disposed ? a.disposalDate : null,
      costBf: costBf / 100,
      additions: additions / 100,
      disposals: disposals / 100,
      costCf: costCf / 100,
      accBf: accBf / 100,
      charge: charge / 100,
      eliminated: eliminated / 100,
      accCf: accCf / 100,
      nbvCf: (costCf - accCf) / 100,
      proceeds: proceeds === null ? null : proceeds / 100,
      gainLoss: proceeds === null ? null : (proceeds - (costSen - eliminated)) / 100,
    });
  }

  const sum = (list: ScheduleRow[]): Totals => Object.fromEntries(KEYS.map((k) => [k, list.reduce((s, r) => s + toSen(r[k]), 0) / 100])) as Totals;
  const categories = [...new Set(rows.map((r) => r.category))].map((category) => ({ category, ...sum(rows.filter((r) => r.category === category)) }));
  const totals = sum(rows);

  // Ledger: the categories' accounts at the year end (every category, so an account with no assets still shows).
  const allCats = await db()
    .select({ costCode: cost.code, costName: cost.name, accCode: acc.code, accName: acc.name })
    .from(schema.assetCategories)
    .innerJoin(cost, eq(cost.id, schema.assetCategories.costAccountId))
    .innerJoin(acc, eq(acc.id, schema.assetCategories.accumulatedAccountId));
  for (const c of allCats) {
    costCodes.add(c.costCode);
    accCodes.add(c.accCode);
  }
  const names = new Map(allCats.flatMap((c) => [[c.costCode, c.costName] as const, [c.accCode, c.accName] as const]));
  const bals = await accountBalances(db(), { to: y.end, codes: [...costCodes, ...accCodes] });
  const ledgerOf = (codes: Set<string>, sign: 1 | -1): Sen => bals.filter((b) => codes.has(b.code)).reduce((s, b) => s + sign * b.netSen, 0);
  const ledgerCost = ledgerOf(costCodes, 1);
  const ledgerAcc = ledgerOf(accCodes, -1);
  const ledger = [
    { item: `Cost (${[...costCodes].sort().map((c) => `${c} ${names.get(c) ?? ""}`.trim()).join(", ")})`, register: totals.costCf, ledger: ledgerCost / 100, difference: (toSen(totals.costCf) - ledgerCost) / 100 },
    { item: `Accumulated depreciation (${[...accCodes].sort().map((c) => `${c} ${names.get(c) ?? ""}`.trim()).join(", ")})`, register: totals.accCf, ledger: ledgerAcc / 100, difference: (toSen(totals.accCf) - ledgerAcc) / 100 },
  ];
  return { year: y, rows, categories, totals, ledger };
}

export async function fixedAssetScheduleDoc(y: Period): Promise<ReportDoc> {
  const s = await fixedAssetSchedule(y);
  const total = (label: string, t: Totals) => ({ category: label, ...t, kind: "total" });
  const disposals = s.rows.filter((r) => r.disposalDate);
  const differs = s.ledger.some((l) => l.difference !== 0);
  return {
    title: "Fixed asset schedule",
    subtitle: `Financial year ${formatDate(y.start)} – ${formatDate(y.end)}`,
    meta: [
      { label: "Assets", value: String(s.rows.length) },
      { label: "Ledger", value: differs ? "Differs from the register; see the ledger comparison" : "Agrees with the register" },
    ],
    kpis: [
      { label: "Cost carried forward", value: s.totals.costCf, format: "money" },
      { label: "Depreciation for the year", value: s.totals.charge, format: "money" },
      { label: "Accumulated depreciation", value: s.totals.accCf, format: "money" },
      { label: "Net book value", value: s.totals.nbvCf, format: "money" },
    ],
    sheets: [
      {
        name: "Cost",
        columns: [
          { key: "category", label: "Category" },
          { key: "costBf", label: "Brought forward", format: "money" },
          { key: "additions", label: "Additions", format: "money" },
          { key: "disposals", label: "Disposals", format: "money" },
          { key: "costCf", label: "Carried forward", format: "money" },
        ],
        rows: s.categories.length ? [...s.categories, total("Total", s.totals)] : [],
      },
      {
        name: "Accumulated depreciation",
        columns: [
          { key: "category", label: "Category" },
          { key: "accBf", label: "Brought forward", format: "money" },
          { key: "charge", label: "Charge for the year", format: "money" },
          { key: "eliminated", label: "On disposals", format: "money" },
          { key: "accCf", label: "Carried forward", format: "money" },
          { key: "nbvCf", label: "Net book value", format: "money" },
        ],
        rows: s.categories.length ? [...s.categories, total("Total", s.totals)] : [],
      },
      {
        name: "Disposals",
        columns: [
          { key: "asset", label: "Asset" },
          { key: "disposalDate", label: "Disposed of", format: "date" },
          { key: "disposals", label: "Cost", format: "money" },
          { key: "eliminated", label: "Accumulated depreciation", format: "money" },
          { key: "nbv", label: "Net book value", format: "money" },
          { key: "proceeds", label: "Proceeds", format: "money" },
          { key: "gainLoss", label: "Gain / (loss)", format: "money" },
        ],
        rows: disposals.map((r) => ({ ...r, asset: `${r.assetNo} ${r.name}`, nbv: (toSen(r.disposals) - toSen(r.eliminated)) / 100 })),
      },
      {
        name: "Ledger comparison",
        columns: [
          { key: "item", label: "At the year end" },
          { key: "register", label: "Register", format: "money" },
          { key: "ledger", label: "Ledger", format: "money" },
          { key: "difference", label: "Difference", format: "money" },
        ],
        rows: s.ledger,
        note: differs
          ? "A difference usually means an asset was registered as already in the ledger, or a cost or depreciation entry was made by journal instead of through the register. Accounting → Reconciliation lists the current differences."
          : undefined,
      },
      {
        name: "Assets",
        columns: [
          { key: "assetNo", label: "Asset no." },
          { key: "name", label: "Asset" },
          { key: "category", label: "Category" },
          { key: "acquisitionDate", label: "Acquired", format: "date" },
          { key: "disposalDate", label: "Disposed of", format: "date" },
          ...KEYS.map((k) => ({ key: k, label: LABELS[k], format: "money" as const })),
        ],
        rows: s.rows,
        pdfRows: 0,
      },
    ],
    notes: [
      "From the fixed-asset register. Depreciation is counted in the year of the month it covers; the charge on disposal runs to the end of the disposal month.",
      "Depreciation charged before an asset entered the register is brought forward for an asset held at the start of the year, and counted in the year's charge for one added in the year.",
    ],
  };
}

const LABELS: Record<(typeof KEYS)[number], string> = {
  costBf: "Cost b/f",
  additions: "Additions",
  disposals: "Disposals",
  costCf: "Cost c/f",
  accBf: "Acc. depreciation b/f",
  charge: "Charge",
  eliminated: "Eliminated",
  accCf: "Acc. depreciation c/f",
  nbvCf: "NBV c/f",
};
