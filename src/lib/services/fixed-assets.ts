/**
 * Fixed asset register and depreciation (straight line, monthly).
 *
 *  - Each asset depreciates from the first day of its start month. The schedule sets the accumulated
 *    depreciation at the end of each month: (cost − residual) × months elapsed ÷ useful life, rounded to the
 *    sen, so the monthly charges add up to the depreciable amount exactly.
 *  - A monthly run charges every asset the difference between its scheduled accumulated depreciation and what
 *    has already been charged. An asset registered late therefore catches up in its first run.
 *  - Runs go month by month. Only the latest run can be reversed, and only while its month is open.
 *  - Disposal charges any depreciation still due up to and including the disposal month, then removes the
 *    cost and accumulated depreciation and books the gain or loss (4920).
 *
 * The register and the ledger are compared in reconcileFixedAssets() (services/reconciliation.ts).
 */
import { and, desc, eq, inArray, sql } from "drizzle-orm";
import { db, schema, type DbOrTx } from "@/lib/db";
import { ACC } from "@/lib/db/seed-data";
import { DomainError } from "@/lib/errors";
import { audit } from "@/lib/audit";
import { localDate } from "@/lib/dates";
import { fromSen, toSen, type Sen } from "@/lib/money";
import { nextNumber } from "@/lib/sequences";
import { lockDate, postEntry, reverseEntry, type LedgerLine } from "./ledger";
import { invoiceLineMyr } from "./purchasing";

export class AssetError extends DomainError {}

/* ───────────── Months ───────────── */

const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

/** YYYY-MM-01 for any date in the month. */
export const firstOfMonth = (date: string) => `${date.slice(0, 7)}-01`;
const monthIndex = (period: string) => Number(period.slice(0, 4)) * 12 + Number(period.slice(5, 7)) - 1;
export function addMonths(period: string, n: number): string {
  const i = monthIndex(period) + n;
  return `${Math.floor(i / 12)}-${String((i % 12) + 1).padStart(2, "0")}-01`;
}
export function monthEnd(period: string): string {
  const [y, m] = [Number(period.slice(0, 4)), Number(period.slice(5, 7))];
  const days = new Date(Date.UTC(y, m, 0)).getUTCDate();
  return `${period.slice(0, 7)}-${String(days).padStart(2, "0")}`;
}
export const monthLabel = (period: string) => `${MONTHS[Number(period.slice(5, 7)) - 1]} ${period.slice(0, 4)}`;

/* ───────────── Schedule ───────────── */

export type ScheduleAsset = {
  cost: string;
  residualValue: string;
  usefulLifeMonths: number;
  depreciationStart: string;
  openingAccumulated: string;
  openingThrough: string | null;
};

/**
 * Scheduled accumulated depreciation (sen) at the end of `period`. Depreciation charged before the asset entered
 * the register (opening) stands as charged; the rest is spread evenly over the months of life that remain.
 */
export function scheduledAccumulated(a: ScheduleAsset, period: string): Sen {
  const depreciable = toSen(a.cost) - toSen(a.residualValue);
  const opening = toSen(a.openingAccumulated);
  const elapsed = monthIndex(period) - monthIndex(a.depreciationStart) + 1;
  const openingMonths = a.openingThrough ? monthIndex(a.openingThrough) - monthIndex(a.depreciationStart) + 1 : 0;
  if (elapsed <= openingMonths) return opening;
  const remainingMonths = Math.max(a.usefulLifeMonths - openingMonths, 1);
  const months = Math.min(elapsed - openingMonths, remainingMonths);
  return opening + Math.round(((depreciable - opening) * months) / remainingMonths);
}

/** Last month with a charge (the month the asset becomes fully depreciated). */
export function finalPeriod(a: ScheduleAsset): string {
  const openingMonths = a.openingThrough ? monthIndex(a.openingThrough) - monthIndex(a.depreciationStart) + 1 : 0;
  return addMonths(a.depreciationStart, Math.max(a.usefulLifeMonths, openingMonths + 1) - 1);
}

/* ───────────── Queries shared by the services ───────────── */

type AssetRow = typeof schema.fixedAssets.$inferSelect;

async function chargedSen(tx: DbOrTx, assetIds: string[]): Promise<Map<string, { sen: Sen; through: string | null }>> {
  const out = new Map<string, { sen: Sen; through: string | null }>();
  if (!assetIds.length) return out;
  const rows = await tx
    .select({ assetId: schema.depreciationLines.assetId, total: sql<string>`sum(${schema.depreciationLines.amount})`, through: sql<string | null>`max(${schema.depreciationLines.throughPeriod})::text` })
    .from(schema.depreciationLines)
    .where(and(inArray(schema.depreciationLines.assetId, assetIds), eq(schema.depreciationLines.isActive, true)))
    .groupBy(schema.depreciationLines.assetId);
  for (const r of rows) out.set(r.assetId, { sen: toSen(r.total), through: r.through });
  return out;
}

/** Accumulated depreciation of each asset so far: opening plus every charge from runs and disposals. */
export async function accumulatedSen(tx: DbOrTx, assets: Pick<AssetRow, "id" | "openingAccumulated">[]): Promise<Map<string, Sen>> {
  const charged = await chargedSen(tx, assets.map((a) => a.id));
  return new Map(assets.map((a) => [a.id, toSen(a.openingAccumulated) + (charged.get(a.id)?.sen ?? 0)]));
}

async function categoryAccounts(tx: DbOrTx, categoryId: string) {
  const cost = sql<string>`(SELECT code FROM accounts WHERE id = ${schema.assetCategories.costAccountId})`;
  const accumulated = sql<string>`(SELECT code FROM accounts WHERE id = ${schema.assetCategories.accumulatedAccountId})`;
  const expense = sql<string>`(SELECT code FROM accounts WHERE id = ${schema.assetCategories.expenseAccountId})`;
  const [c] = await tx
    .select({ id: schema.assetCategories.id, name: schema.assetCategories.name, life: schema.assetCategories.defaultLifeMonths, isActive: schema.assetCategories.isActive, cost, accumulated, expense })
    .from(schema.assetCategories)
    .where(eq(schema.assetCategories.id, categoryId))
    .limit(1);
  if (!c) throw new AssetError("Asset category not found");
  return c;
}

async function bankGlCode(tx: DbOrTx, bankAccountId: string): Promise<string> {
  const [b] = await tx
    .select({ code: schema.accounts.code, active: schema.bankAccounts.isActive })
    .from(schema.bankAccounts)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.bankAccounts.accountId))
    .where(eq(schema.bankAccounts.id, bankAccountId))
    .limit(1);
  if (!b) throw new AssetError("Bank account not found");
  return b.code;
}

/* ───────────── Register an asset ───────────── */

export type AssetInput = {
  name: string;
  description?: string | null;
  categoryId: string;
  serialNo?: string | null;
  location?: string | null;
  supplierId?: string | null;
  acquisitionDate: string;
  depreciationStart?: string | null;
  cost?: number | null;
  residualValue?: number | null;
  usefulLifeMonths?: number | null;
  funding: "bank" | "supplier_invoice" | "existing" | "opening";
  bankAccountId?: string | null;
  supplierInvoiceLineId?: string | null;
  openingAccumulated?: number | null;
  openingThrough?: string | null;
  openingDate?: string | null;
};

const FUNDING_LABEL = { bank: "paid from bank", supplier_invoice: "from a supplier invoice", existing: "already in the ledger", opening: "opening balance" } as const;

/** A posted, unvoided supplier-invoice line on a fixed-asset cost account, with the ringgit it posted. */
export async function invoiceLineForAsset(tx: DbOrTx, lineId: string) {
  const [line] = await tx
    .select({ line: schema.supplierInvoiceLines, inv: schema.supplierInvoices, code: schema.accounts.code, subtype: schema.accounts.subtype })
    .from(schema.supplierInvoiceLines)
    .innerJoin(schema.supplierInvoices, eq(schema.supplierInvoices.id, schema.supplierInvoiceLines.supplierInvoiceId))
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.supplierInvoiceLines.accountId))
    .where(eq(schema.supplierInvoiceLines.id, lineId))
    .limit(1);
  if (!line) throw new AssetError("Supplier invoice line not found");
  if (line.inv.status === "draft" || line.inv.status === "void") throw new AssetError(`Supplier invoice ${line.inv.internalNo} is ${line.inv.status}; only a posted invoice can be capitalised`);
  const lines = await tx
    .select({ id: schema.supplierInvoiceLines.id, amount: schema.supplierInvoiceLines.amount })
    .from(schema.supplierInvoiceLines)
    .where(eq(schema.supplierInvoiceLines.supplierInvoiceId, line.inv.id))
    .orderBy(schema.supplierInvoiceLines.id);
  const myr = invoiceLineMyr(line.inv, lines);
  const myrSen = myr[lines.findIndex((l) => l.id === lineId)];
  return { ...line, myrSen };
}

export async function createAsset(userId: string, input: AssetInput) {
  const name = input.name?.trim();
  if (!name) throw new AssetError("Enter the asset's name");
  return db().transaction(async (tx) => {
    const cat = await categoryAccounts(tx, input.categoryId);
    if (!cat.isActive) throw new AssetError(`Category ${cat.name} is no longer in use`);
    let costSen = toSen(input.cost ?? 0);
    let supplierId = input.supplierId ?? null;
    let acquisitionDate = input.acquisitionDate;
    if (input.funding === "supplier_invoice") {
      if (!input.supplierInvoiceLineId) throw new AssetError("Choose the supplier-invoice line this asset was bought on");
      const line = await invoiceLineForAsset(tx, input.supplierInvoiceLineId);
      if (line.code !== cat.cost) throw new AssetError(`That invoice line was posted to account ${line.code}, but ${cat.name} assets are held in ${cat.cost}`);
      const [taken] = await tx
        .select({ assetNo: schema.fixedAssets.assetNo })
        .from(schema.fixedAssets)
        .where(and(eq(schema.fixedAssets.supplierInvoiceLineId, input.supplierInvoiceLineId), sql`${schema.fixedAssets.status} <> 'cancelled'`))
        .limit(1);
      if (taken) throw new AssetError(`That invoice line is already registered as ${taken.assetNo}`);
      // The register must hold what the ledger holds: the line's ringgit, including its share of purchase tax.
      costSen = line.myrSen;
      supplierId = line.inv.supplierId;
      acquisitionDate = acquisitionDate || line.inv.invoiceDate;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(acquisitionDate ?? "")) throw new AssetError("Enter the acquisition date");
    if (costSen <= 0) throw new AssetError("Enter the cost");
    const residualSen = toSen(input.residualValue ?? 0);
    if (residualSen < 0 || residualSen >= costSen) throw new AssetError("The residual value must be at least zero and less than the cost");
    const life = input.usefulLifeMonths ?? cat.life;
    if (!Number.isInteger(life) || life < 1 || life > 600) throw new AssetError("Enter a useful life between 1 and 600 months");
    const depreciationStart = firstOfMonth(input.depreciationStart || acquisitionDate);
    if (depreciationStart < firstOfMonth(acquisitionDate)) throw new AssetError("Depreciation cannot start before the month the asset was acquired");

    const openingSen = toSen(input.openingAccumulated ?? 0);
    let openingThrough: string | null = null;
    if (input.funding === "existing" || input.funding === "opening") {
      if (openingSen < 0 || openingSen > costSen - residualSen) throw new AssetError("Depreciation already charged cannot exceed the cost less the residual value");
      if (openingSen > 0) {
        if (!input.openingThrough) throw new AssetError("Enter the last month the depreciation already charged covers");
        openingThrough = firstOfMonth(input.openingThrough);
        if (openingThrough < depreciationStart) throw new AssetError("The depreciation already charged must cover months on or after the depreciation start");
      }
    } else if (openingSen > 0) {
      throw new AssetError("Depreciation already charged applies only to assets already in the ledger or brought in as opening balances");
    }
    if (input.funding === "bank" && !input.bankAccountId) throw new AssetError("Choose the bank account the asset was paid from");

    const assetNo = await nextNumber(tx, "FA", { pad: 5 });
    const [asset] = await tx
      .insert(schema.fixedAssets)
      .values({
        assetNo,
        name,
        description: input.description?.trim() || null,
        categoryId: cat.id,
        serialNo: input.serialNo?.trim() || null,
        location: input.location?.trim() || null,
        supplierId,
        acquisitionDate,
        depreciationStart,
        cost: fromSen(costSen),
        residualValue: fromSen(residualSen),
        usefulLifeMonths: life,
        openingAccumulated: fromSen(openingSen),
        openingThrough,
        funding: input.funding,
        bankAccountId: input.funding === "bank" ? input.bankAccountId! : null,
        supplierInvoiceLineId: input.funding === "supplier_invoice" ? input.supplierInvoiceLineId! : null,
        createdBy: userId,
      })
      .returning();

    if (input.funding === "bank") {
      await postEntry(tx, {
        date: acquisitionDate,
        description: `Fixed asset ${assetNo}: ${name}`,
        sourceType: "fixed_asset",
        sourceId: asset.id,
        sourceEvent: "acquisition",
        lines: [
          { account: cat.cost, debit: costSen, supplierId },
          { account: await bankGlCode(tx, input.bankAccountId!), credit: costSen },
        ],
        userId,
      });
    } else if (input.funding === "opening") {
      const date = input.openingDate || localDate();
      if (date < acquisitionDate) throw new AssetError("The opening balance date cannot be before the acquisition date");
      await postEntry(tx, {
        date,
        description: `Opening balance, fixed asset ${assetNo}: ${name}`,
        sourceType: "fixed_asset",
        sourceId: asset.id,
        sourceEvent: "acquisition",
        lines: [
          { account: cat.cost, debit: costSen },
          { account: cat.accumulated, credit: openingSen },
          { account: ACC.openingEquity, credit: costSen - openingSen },
        ],
        userId,
      });
    }
    await audit(
      { userId, action: "accounting.asset.create", entityType: "fixed_asset", entityId: asset.id, summary: `${assetNo} ${name}, RM ${fromSen(costSen)} (${FUNDING_LABEL[input.funding]})` },
      tx,
    );
    return asset;
  });
}

/** Cancels a registration made in error: allowed until the asset has been depreciated or disposed of. */
export async function cancelAsset(userId: string, assetId: string, reason: string) {
  if (!reason?.trim()) throw new AssetError("Give a reason for cancelling the registration");
  return db().transaction(async (tx) => {
    const [a] = await tx.select().from(schema.fixedAssets).where(eq(schema.fixedAssets.id, assetId)).for("update").limit(1);
    if (!a) throw new AssetError("Asset not found");
    if (a.status !== "active") throw new AssetError(`This asset is ${a.status}`);
    const charged = await chargedSen(tx, [a.id]);
    if (charged.get(a.id)) throw new AssetError("This asset has been depreciated; dispose of it instead (reverse the depreciation runs first if the registration itself was wrong)");
    const [je] = await tx
      .select({ id: schema.journalEntries.id })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "fixed_asset"), eq(schema.journalEntries.sourceId, a.id), eq(schema.journalEntries.sourceEvent, "acquisition")))
      .limit(1);
    if (je) await reverseEntry(tx, je.id, localDate(), userId, `Asset ${a.assetNo} registration cancelled: ${reason.trim()}`);
    await tx.update(schema.fixedAssets).set({ status: "cancelled", disposalNote: `Cancelled: ${reason.trim()}`, updatedAt: new Date() }).where(eq(schema.fixedAssets.id, a.id));
    await audit({ userId, action: "accounting.asset.cancel", entityType: "fixed_asset", entityId: a.id, summary: `${a.assetNo}: ${reason.trim()}` }, tx);
  });
}

/* ───────────── Depreciation runs ───────────── */

type Charge = { asset: AssetRow; amount: Sen; expense: string; accumulated: string; catchUp: boolean };

/** Every active asset's charge for the month (scheduled to date less already charged). */
async function chargesFor(tx: DbOrTx, period: string): Promise<Charge[]> {
  const rows = await tx
    .select({
      asset: schema.fixedAssets,
      expense: sql<string>`(SELECT code FROM accounts WHERE id = ${schema.assetCategories.expenseAccountId})`,
      accumulated: sql<string>`(SELECT code FROM accounts WHERE id = ${schema.assetCategories.accumulatedAccountId})`,
    })
    .from(schema.fixedAssets)
    .innerJoin(schema.assetCategories, eq(schema.assetCategories.id, schema.fixedAssets.categoryId))
    .where(and(eq(schema.fixedAssets.status, "active"), sql`${schema.fixedAssets.depreciationStart} <= ${period}::date`));
  const so = await accumulatedSen(tx, rows.map((r) => r.asset));
  const out: Charge[] = [];
  for (const r of rows) {
    const due = scheduledAccumulated(r.asset, period) - (so.get(r.asset.id) ?? 0);
    if (due <= 0) continue;
    const thisMonth = scheduledAccumulated(r.asset, period) - scheduledAccumulated(r.asset, addMonths(period, -1));
    out.push({ asset: r.asset, amount: due, expense: r.expense, accumulated: r.accumulated, catchUp: due > thisMonth });
  }
  return out;
}

/** The month the next run must be for (null before the first run: any month may start the sequence). */
export async function nextRunPeriod(tx: DbOrTx = db()): Promise<string | null> {
  const [last] = await tx
    .select({ period: schema.depreciationRuns.period })
    .from(schema.depreciationRuns)
    .where(eq(schema.depreciationRuns.status, "posted"))
    .orderBy(desc(schema.depreciationRuns.period))
    .limit(1);
  return last ? addMonths(last.period, 1) : null;
}

/** What a run for the month would post, without posting it. */
export async function previewDepreciation(period: string) {
  const p = firstOfMonth(period);
  const charges = await chargesFor(db(), p);
  return {
    period: p,
    total: fromSen(charges.reduce((a, c) => a + c.amount, 0)),
    lines: charges.map((c) => ({ assetId: c.asset.id, assetNo: c.asset.assetNo, name: c.asset.name, amount: fromSen(c.amount), catchUp: c.catchUp })),
  };
}

export async function runDepreciation(userId: string, period: string) {
  if (!/^\d{4}-\d{2}(-\d{2})?$/.test(period ?? "")) throw new AssetError("Choose the month to depreciate");
  const p = firstOfMonth(period.length === 7 ? `${period}-01` : period);
  if (p > firstOfMonth(localDate())) throw new AssetError("A month can be depreciated once it has started, not in advance");
  return db().transaction(async (tx) => {
    // One run at a time: the advisory lock serialises concurrent runs before the sequence check.
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('depreciation_run'))`);
    const expected = await nextRunPeriod(tx);
    if (expected && p !== expected) {
      throw new AssetError(p < expected ? `${monthLabel(p)} has already been depreciated` : `Depreciate ${monthLabel(expected)} first; runs go month by month`);
    }
    const lock = await lockDate(tx);
    if (lock && monthEnd(p) <= lock) throw new AssetError(`${monthLabel(p)} is in a locked period; depreciation is dated the last day of the month`);
    const charges = await chargesFor(tx, p);
    const totalSen = charges.reduce((a, c) => a + c.amount, 0);
    const [run] = await tx.insert(schema.depreciationRuns).values({ period: p, total: fromSen(totalSen), createdBy: userId }).returning();
    if (charges.length) {
      await tx.insert(schema.depreciationLines).values(charges.map((c) => ({ runId: run.id, assetId: c.asset.id, throughPeriod: p, amount: fromSen(c.amount) })));
      // One debit and one credit per account pair, so the entry stays readable with many assets.
      const pairs = new Map<string, { expense: string; accumulated: string; sen: Sen; count: number }>();
      for (const c of charges) {
        const k = `${c.expense}|${c.accumulated}`;
        const cur = pairs.get(k) ?? { expense: c.expense, accumulated: c.accumulated, sen: 0, count: 0 };
        cur.sen += c.amount;
        cur.count += 1;
        pairs.set(k, cur);
      }
      const lines: LedgerLine[] = [];
      for (const v of pairs.values()) {
        lines.push({ account: v.expense, debit: v.sen, description: `Depreciation, ${v.count} asset${v.count === 1 ? "" : "s"}` });
        lines.push({ account: v.accumulated, credit: v.sen, description: `Depreciation, ${v.count} asset${v.count === 1 ? "" : "s"}` });
      }
      await postEntry(tx, { date: monthEnd(p), description: `Depreciation, ${monthLabel(p)}`, sourceType: "depreciation", sourceId: run.id, lines, userId });
    }
    await audit({ userId, action: "accounting.depreciation.run", entityType: "depreciation_run", entityId: run.id, summary: `${monthLabel(p)}: RM ${fromSen(totalSen)} on ${charges.length} assets` }, tx);
    return { runId: run.id, period: p, total: fromSen(totalSen), assets: charges.length, catchUps: charges.filter((c) => c.catchUp).length };
  });
}

/** Reverses the latest run (its month must still be open), so it can be run again after a correction. */
export async function reverseDepreciationRun(userId: string, runId: string, reason: string) {
  if (!reason?.trim()) throw new AssetError("Give a reason for reversing the run");
  return db().transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('depreciation_run'))`);
    const [run] = await tx.select().from(schema.depreciationRuns).where(eq(schema.depreciationRuns.id, runId)).for("update").limit(1);
    if (!run) throw new AssetError("Depreciation run not found");
    if (run.status !== "posted") throw new AssetError("This run is already reversed");
    const next = await nextRunPeriod(tx);
    if (next && addMonths(run.period, 1) !== next) throw new AssetError("Only the latest run can be reversed; reverse the later months first");
    const lock = await lockDate(tx);
    if (lock && monthEnd(run.period) <= lock) throw new AssetError(`${monthLabel(run.period)} is in a locked period`);
    const disposedSince = await tx
      .select({ assetNo: schema.fixedAssets.assetNo })
      .from(schema.depreciationLines)
      .innerJoin(schema.fixedAssets, eq(schema.fixedAssets.id, schema.depreciationLines.assetId))
      .where(and(eq(schema.depreciationLines.runId, run.id), eq(schema.fixedAssets.status, "disposed")))
      .limit(1);
    if (disposedSince.length) throw new AssetError(`Asset ${disposedSince[0].assetNo} in this run has since been disposed of; the run can no longer be reversed`);
    const [je] = await tx
      .select({ id: schema.journalEntries.id })
      .from(schema.journalEntries)
      .where(and(eq(schema.journalEntries.sourceType, "depreciation"), eq(schema.journalEntries.sourceId, run.id), eq(schema.journalEntries.sourceEvent, "main")))
      .limit(1);
    if (je) await reverseEntry(tx, je.id, monthEnd(run.period), userId, reason.trim());
    await tx.update(schema.depreciationLines).set({ isActive: false }).where(eq(schema.depreciationLines.runId, run.id));
    await tx.update(schema.depreciationRuns).set({ status: "reversed", reversedAt: new Date() }).where(eq(schema.depreciationRuns.id, run.id));
    await audit({ userId, action: "accounting.depreciation.reverse", entityType: "depreciation_run", entityId: run.id, summary: `${monthLabel(run.period)}: ${reason.trim()}` }, tx);
  });
}

/* ───────────── Disposal ───────────── */

export type DisposalInput = { date: string; proceeds?: number | null; bankAccountId?: string | null; note?: string | null };

export async function disposeAsset(userId: string, assetId: string, input: DisposalInput) {
  const proceedsSen = toSen(input.proceeds ?? 0);
  if (proceedsSen < 0) throw new AssetError("Proceeds cannot be negative");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(input.date ?? "")) throw new AssetError("Enter the disposal date");
  return db().transaction(async (tx) => {
    const [a] = await tx.select().from(schema.fixedAssets).where(eq(schema.fixedAssets.id, assetId)).for("update").limit(1);
    if (!a) throw new AssetError("Asset not found");
    if (a.status !== "active") throw new AssetError(`This asset is ${a.status}`);
    if (input.date < a.acquisitionDate) throw new AssetError("The disposal date cannot be before the acquisition date");
    const cat = await categoryAccounts(tx, a.categoryId);
    const period = firstOfMonth(input.date);
    const charged = (await chargedSen(tx, [a.id])).get(a.id);
    if (charged?.through && charged.through > period) {
      throw new AssetError(`This asset has been depreciated up to ${monthLabel(charged.through)}; date the disposal in or after that month, or reverse the later runs first`);
    }
    const costSen = toSen(a.cost);
    const soFar = toSen(a.openingAccumulated) + (charged?.sen ?? 0);
    // Depreciation runs to the end of the disposal month (full-month convention).
    const catchUp = period >= a.depreciationStart ? Math.max(scheduledAccumulated(a, period) - soFar, 0) : 0;
    const accumulated = soFar + catchUp;
    const nbv = costSen - accumulated;
    const gain = proceedsSen - nbv;
    let proceedsAccount: string | null = null;
    if (proceedsSen > 0) proceedsAccount = input.bankAccountId ? await bankGlCode(tx, input.bankAccountId) : "1310";
    const lines: LedgerLine[] = [];
    if (catchUp > 0) {
      lines.push({ account: cat.expense, debit: catchUp, description: `Depreciation to ${monthLabel(period)}` });
      lines.push({ account: cat.accumulated, credit: catchUp, description: `Depreciation to ${monthLabel(period)}` });
    }
    lines.push({ account: cat.accumulated, debit: accumulated, description: "Accumulated depreciation removed" });
    if (proceedsAccount) lines.push({ account: proceedsAccount, debit: proceedsSen, description: input.bankAccountId ? "Disposal proceeds" : "Disposal proceeds receivable" });
    lines.push({ account: cat.cost, credit: costSen, description: "Cost removed" });
    if (gain > 0) lines.push({ account: ACC.assetDisposal, credit: gain, description: "Gain on disposal" });
    if (gain < 0) lines.push({ account: ACC.assetDisposal, debit: -gain, description: "Loss on disposal" });
    await postEntry(tx, { date: input.date, description: `Disposal of fixed asset ${a.assetNo}: ${a.name}`, sourceType: "fixed_asset", sourceId: a.id, sourceEvent: "disposal", lines, userId });
    if (catchUp > 0) await tx.insert(schema.depreciationLines).values({ runId: null, assetId: a.id, throughPeriod: period, amount: fromSen(catchUp) });
    await tx
      .update(schema.fixedAssets)
      .set({ status: "disposed", disposalDate: input.date, disposalProceeds: fromSen(proceedsSen), disposalNote: input.note?.trim() || null, updatedAt: new Date() })
      .where(eq(schema.fixedAssets.id, a.id));
    await audit(
      {
        userId,
        action: "accounting.asset.dispose",
        entityType: "fixed_asset",
        entityId: a.id,
        summary: `${a.assetNo}: proceeds RM ${fromSen(proceedsSen)}, net book value RM ${fromSen(nbv)}, ${gain >= 0 ? "gain" : "loss"} RM ${fromSen(Math.abs(gain))}`,
      },
      tx,
    );
    return { assetNo: a.assetNo, nbv: fromSen(nbv), gain: fromSen(gain), catchUp: fromSen(catchUp) };
  });
}

/* ───────────── Categories ───────────── */

export type CategoryInput = { name: string; costAccountCode: string; accumulatedAccountCode: string; expenseAccountCode: string; defaultLifeMonths: number };

export async function createAssetCategory(userId: string, input: CategoryInput) {
  const name = input.name?.trim();
  if (!name) throw new AssetError("Enter the category name");
  if (!Number.isInteger(input.defaultLifeMonths) || input.defaultLifeMonths < 1 || input.defaultLifeMonths > 600) throw new AssetError("Enter a default life between 1 and 600 months");
  return db().transaction(async (tx) => {
    const codes = [input.costAccountCode, input.accumulatedAccountCode, input.expenseAccountCode];
    const rows = await tx.select({ id: schema.accounts.id, code: schema.accounts.code, type: schema.accounts.type, subtype: schema.accounts.subtype }).from(schema.accounts).where(inArray(schema.accounts.code, codes));
    const by = new Map(rows.map((r) => [r.code, r]));
    const cost = by.get(input.costAccountCode);
    const acc = by.get(input.accumulatedAccountCode);
    const exp = by.get(input.expenseAccountCode);
    if (!cost || cost.subtype !== "fixed_asset") throw new AssetError("The cost account must be a fixed-asset account");
    if (!acc || acc.subtype !== "fixed_asset") throw new AssetError("The accumulated depreciation account must be a fixed-asset account");
    if (cost.code === acc.code) throw new AssetError("Cost and accumulated depreciation need separate accounts");
    if (!exp || exp.type !== "expense") throw new AssetError("The depreciation account must be an expense account");
    // An account is either a cost account or an accumulated-depreciation account, never both.
    const clash = await tx.execute<{ name: string }>(sql`
      SELECT name FROM asset_categories
      WHERE cost_account_id = ${acc.id} OR accumulated_account_id = ${cost.id} LIMIT 1`);
    if (clash.rows.length) throw new AssetError(`Category ${clash.rows[0].name} already uses one of these accounts the other way round`);
    const [row] = await tx
      .insert(schema.assetCategories)
      .values({ name, costAccountId: cost.id, accumulatedAccountId: acc.id, expenseAccountId: exp.id, defaultLifeMonths: input.defaultLifeMonths })
      .onConflictDoNothing({ target: schema.assetCategories.name })
      .returning();
    if (!row) throw new AssetError(`A category called ${name} already exists`);
    await audit({ userId, action: "accounting.asset_category.create", entityType: "asset_category", entityId: row.id, summary: `${name}: ${cost.code}/${acc.code}/${exp.code}, ${input.defaultLifeMonths} months` }, tx);
    return row;
  });
}

export async function updateAssetCategory(userId: string, id: string, input: { defaultLifeMonths?: number; isActive?: boolean }) {
  return db().transaction(async (tx) => {
    const [c] = await tx.select().from(schema.assetCategories).where(eq(schema.assetCategories.id, id)).limit(1);
    if (!c) throw new AssetError("Asset category not found");
    const patch: Partial<typeof schema.assetCategories.$inferInsert> = {};
    if (input.defaultLifeMonths !== undefined) {
      if (!Number.isInteger(input.defaultLifeMonths) || input.defaultLifeMonths < 1 || input.defaultLifeMonths > 600) throw new AssetError("Enter a default life between 1 and 600 months");
      patch.defaultLifeMonths = input.defaultLifeMonths;
    }
    if (input.isActive !== undefined) patch.isActive = input.isActive;
    await tx.update(schema.assetCategories).set(patch).where(eq(schema.assetCategories.id, id));
    await audit({ userId, action: "accounting.asset_category.update", entityType: "asset_category", entityId: id, summary: `${c.name}: ${JSON.stringify(patch)}` }, tx);
  });
}

