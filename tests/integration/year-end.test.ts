/**
 * Phase 3: partners, the year-end close, and the equity reports. Calendar financial years, manual journals:
 *   FY2024: capital 10,000 (1 Oct); rent 500 (1 Nov)                          → loss 500.
 *   FY2025: income 3,000.01 (15 Jun); rent 1,000 (10 Sep); Aina draws 300 (30 Nov) → profit 2,000.01.
 *   FY2026: income 500 (1 Feb)                                                → profit 500, year not ended.
 * Partners: Aina 50%, Bakar 30%, Chen 20%.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { sql } from "drizzle-orm";
import { closeDb, db, schema } from "@/lib/db";
import { createManualJournal } from "@/lib/services/accounting";
import { balanceSheet, cashFlow, trialBalance } from "@/lib/services/analytics/finance";
import { cancelRequest, submitForPosting } from "@/lib/services/approvals";
import { changesInEquity, changesInEquityDoc, retainedEarningsByYear } from "@/lib/services/equity-reports";
import { createPartner, listPartners, updatePartner } from "@/lib/services/partners";
import { allocateProfit, assertAccountingSettingsChange, closeFinancialYear, closeHistory, reopenFinancialYear, yearEndStatus } from "@/lib/services/year-end";
import { getSettings } from "@/lib/settings";
import { resetDatabase } from "../helpers/db";

let fm: string; // finance manager: closes
let director: string; // reopens
const jn = (date: string, description: string, dr: string, cr: string, amount: number) =>
  createManualJournal(fm, { date, description, lines: [{ accountCode: dr, debit: amount }, { accountCode: cr, credit: amount }] });

const balanceOf = async (code: string, to = "2099-12-31") => {
  const r = await db().execute(sql`
    SELECT COALESCE(SUM(jl.credit - jl.debit), 0) AS b FROM journal_lines jl
    JOIN journal_entries je ON je.id = jl.journal_entry_id JOIN accounts a ON a.id = jl.account_id
    WHERE a.code = ${code} AND je.status = 'posted' AND je.entry_date <= ${to}`);
  return Number((r.rows[0] as { b: string }).b);
};

beforeAll(async () => {
  await resetDatabase();
  const [u1] = await db().insert(schema.users).values({ email: "fm@example.com", name: "Finance", role: "finance_manager", passwordHash: "x" }).returning();
  const [u2] = await db().insert(schema.users).values({ email: "dir@example.com", name: "Director", role: "director", passwordHash: "x" }).returning();
  fm = u1.id;
  director = u2.id;
  await jn("2024-10-01", "Partners' capital", "1010", "3000", 10000);
  await jn("2024-11-01", "Rent", "6110", "1010", 500);
  await jn("2025-06-15", "Consulting income", "1010", "4900", 3000.01);
  await jn("2025-09-10", "Rent", "6110", "1010", 1000);
  await jn("2026-02-01", "Consulting income", "1010", "4900", 500);
});

afterAll(async () => {
  await closeDb();
});

describe("allocating profit by ratio", () => {
  const ps = [
    { id: "c", name: "Chen", profitShareBps: 2000, currentCode: "3303" },
    { id: "a", name: "Aina", profitShareBps: 5000, currentCode: "3301" },
    { id: "b", name: "Bakar", profitShareBps: 3000, currentCode: "3302" },
  ];
  it("gives the rounding remainder to the largest share and always adds up", () => {
    const a = allocateProfit(200001, ps);
    expect(Object.fromEntries(a.map((x) => [x.name, x.amountSen]))).toEqual({ Aina: 100001, Bakar: 60000, Chen: 40000 });
    const loss = allocateProfit(-33333, ps);
    expect(loss.reduce((t, x) => t + x.amountSen, 0)).toBe(-33333);
    expect(loss.every((x) => x.amountSen <= 0)).toBe(true);
  });

  it("breaks a tie for the largest share by name", () => {
    const a = allocateProfit(1, [
      { id: "z", name: "Zara", profitShareBps: 5000, currentCode: "3302" },
      { id: "y", name: "Yusof", profitShareBps: 5000, currentCode: "3301" },
    ]);
    expect(a.find((x) => x.name === "Yusof")!.amountSen).toBe(1);
  });
});

describe("closing a year", () => {
  it("refuses before the partners and their shares are set up", async () => {
    const st = await yearEndStatus("2024-12-31");
    expect(st.canClose).toBe(false);
    expect(st.checks.find((c) => c.key === "partners")!.ok).toBe(false);
    await expect(closeFinancialYear(fm, "2024-12-31")).rejects.toThrow(/Add the partners/);
  });

  it("creates each partner's capital and current accounts", async () => {
    await createPartner(fm, { name: "Aina", profitSharePct: 50, joinedOn: "2024-10-01" });
    await createPartner(fm, { name: "Bakar", profitSharePct: 30 });
    const c = await createPartner(fm, { name: "Chen", profitSharePct: 19.5 });
    let st = await yearEndStatus("2024-12-31");
    expect(st.checks.find((x) => x.key === "partners")!.message).toMatch(/99.5%, not 100%/);
    await updatePartner(fm, c.id, { profitSharePct: 20 });
    const ps = await listPartners();
    expect(ps.map((p) => [p.name, p.capitalCode, p.currentCode, p.profitShareBps])).toEqual([
      ["Aina", "3001", "3301", 5000],
      ["Bakar", "3002", "3302", 3000],
      ["Chen", "3003", "3303", 2000],
    ]);
    const [acc] = await db().select().from(schema.accounts).where(sql`code = '3301'`);
    expect([acc.type, acc.subtype, acc.cashFlowCategory]).toEqual(["equity", "partner_current", "financing"]);
    st = await yearEndStatus("2024-12-31");
    expect(st.canClose).toBe(true);
  });

  it("refuses a year that has not ended, and a later year before an earlier one", async () => {
    const cur = await yearEndStatus("2026-12-31");
    expect(cur.checks.find((c) => c.key === "ended")!.ok).toBe(cur.year.end < new Date().toISOString().slice(0, 10));
    await expect(closeFinancialYear(fm, "2025-12-31")).rejects.toThrow(/Close the earlier year first: ended 31/);
    await expect(yearEndStatus("2025-06-30")).rejects.toThrow(/not the last day of a financial year/);
  });

  it("allocates a loss to the current accounts and locks the year", async () => {
    const r = await closeFinancialYear(fm, "2024-12-31");
    expect(Number(r.profit)).toBe(-500);
    expect(r.allocations.map((a) => [a.name, a.amount])).toEqual([
      ["Aina", "-250.00"],
      ["Bakar", "-150.00"],
      ["Chen", "-100.00"],
    ]);
    expect([await balanceOf("3301"), await balanceOf("3302"), await balanceOf("3303"), await balanceOf("3200")]).toEqual([-250, -150, -100, 500]);
    expect((await getSettings("accounting")).lockDate).toBe("2024-12-31");
    await expect(jn("2024-12-15", "Late rent", "6110", "1010", 10)).rejects.toThrow(/locked/);
  });

  it("refuses while an approval request dated in the year is pending", async () => {
    await jn("2025-11-30", "Aina's drawings", "3301", "1010", 300);
    const held = await submitForPosting(
      "manual_journal",
      { date: "2025-12-20", description: "Accrual", lines: [{ accountCode: "6110", debit: 50 }, { accountCode: "1010", credit: 50 }] },
      { id: fm, role: "finance_manager" },
    );
    if (held.status !== "pending") throw new Error("expected the journal to be held for approval");
    const st = await yearEndStatus("2025-12-31");
    expect(st.checks.find((c) => c.key === "approvals")!.ok).toBe(false);
    await expect(closeFinancialYear(fm, "2025-12-31")).rejects.toThrow(/still pending/);
    await cancelRequest(held.requestId, { id: fm });
  });

  it("allocates a profit by ratio, the remainder to the largest share", async () => {
    const st = await yearEndStatus("2025-12-31");
    expect(st.profitSen).toBe(200001);
    expect(st.canClose).toBe(true);
    const r = await closeFinancialYear(fm, "2025-12-31");
    expect(r.entryNo).toBeTruthy();
    expect(r.previousLockDate).toBe("2024-12-31");
    expect(r.allocations.map((a) => a.amount)).toEqual(["1000.01", "600.00", "400.00"]);
    expect(await balanceOf("3301")).toBeCloseTo(-250 - 300 + 1000.01, 2);
    expect(await balanceOf("3200")).toBeCloseTo(500 - 2000.01, 2);
    expect((await getSettings("accounting")).lockDate).toBe("2025-12-31");
    await expect(closeFinancialYear(fm, "2025-12-31")).rejects.toThrow(/already closed/);
  });
});

describe("statements after the close", () => {
  it("shows the year's profit and its allocation on the balance sheet", async () => {
    const dec = await balanceSheet("2025-12-31");
    expect(dec.retainedEarnings).toBe(0);
    expect(dec.currentYearProfit).toBe(2000.01);
    expect(dec.allocatedThisYear).toBe(-2000.01);
    expect(dec.equity.find((l) => l.code === "3200")).toBeUndefined();
    expect(dec.equity.find((l) => l.code === "3301")!.amount).toBe(450.01);
    expect(dec.difference).toBe(0);

    const jun = await balanceSheet("2026-06-30");
    expect([jun.retainedEarnings, jun.currentYearProfit, jun.allocatedThisYear]).toEqual([0, 500, 0]);
    expect(jun.difference).toBe(0);

    const tb = await trialBalance("2026-01-01");
    expect(tb.rows.find((r) => r.code === "3200")?.credit ?? 0).toBe(0);
    expect(tb.balanced).toBe(true);
  });

  it("keeps the allocation out of the cash flow statement", async () => {
    const cf = await cashFlow({ start: "2025-01-01", end: "2025-12-31" });
    expect(cf.financing.map((l) => [l.code, l.amount])).toEqual([["3301", -300]]);
    expect(cf.operatingAdjustments.find((l) => l.code === "3200")).toBeUndefined();
  });

  it("builds the statement of changes in equity, by column and by partner", async () => {
    const s = await changesInEquity({ start: "2025-01-01", end: "2025-12-31" });
    const row = (k: string) => s.rows.find((r) => r.key === k)!;
    const rm = (k: string) => Object.fromEntries(Object.entries(row(k).amounts).map(([c, v]) => [c, v / 100]));
    expect(rm("opening")).toEqual({ capital: 10000, current: -500, drawings: 0, retained: 0, other: 0 });
    expect(rm("profit")).toEqual({ capital: 0, current: 0, drawings: 0, retained: 2000.01, other: 0 });
    expect(rm("allocated")).toEqual({ capital: 0, current: 2000.01, drawings: 0, retained: -2000.01, other: 0 });
    expect(row("allocated").total).toBe(0);
    expect(rm("drawings").current).toBe(-300);
    expect(rm("closing")).toEqual({ capital: 10000, current: 1200.01, drawings: 0, retained: 0, other: 0 });
    expect(s.reconciles).toBe(true);
    const aina = s.partners.find((p) => p.name === "Aina")!;
    expect([aina.currentOpening, aina.allocated, aina.drawings, aina.currentClosing].map((v) => v / 100)).toEqual([-250, 1000.01, -300, 450.01]);
    expect(s.partners.find((p) => p.name === "Bakar")!.capitalClosing).toBe(0);

    const doc = await changesInEquityDoc({ start: "2025-01-01", end: "2025-12-31" });
    expect(doc.sheets.map((x) => x.name)).toEqual(["Changes in equity", "Partners"]);
    expect(doc.sheets[0].rows.at(-1)).toMatchObject({ kind: "total", total: 11200.01 });
  });

  it("reports retained earnings year by year", async () => {
    const re = await retainedEarningsByYear("2026-12-20");
    expect(re.map((r) => [r.year.end, r.broughtForward / 100, r.profit / 100, r.allocated / 100, r.carriedForward / 100, r.status])).toEqual([
      ["2024-12-31", 0, -500, 500, 0, "closed"],
      ["2025-12-31", 0, 2000.01, -2000.01, 0, "closed"],
      ["2026-12-31", 0, 500, 0, 500, "current"],
    ]);
  });
});

describe("protecting a closed year", () => {
  it("refuses moving the lock before the closed year end or changing the financial year", async () => {
    const s = await getSettings("accounting");
    await expect(assertAccountingSettingsChange(s, { ...s, lockDate: "2025-06-30" })).rejects.toThrow(/is closed/);
    await expect(assertAccountingSettingsChange(s, { ...s, lockDate: "" })).rejects.toThrow(/is closed/);
    await expect(assertAccountingSettingsChange(s, { ...s, financialYearStartMonth: 4 })).rejects.toThrow(/cannot be changed/);
    await expect(assertAccountingSettingsChange(s, { ...s, lockDate: "2026-01-31" })).resolves.toBeUndefined();
  });

  it("the database refuses to change or delete a close record", async () => {
    const [c] = await db().select().from(schema.financialYearCloses).where(sql`year_end = '2025-12-31'`);
    await expect(db().execute(sql`UPDATE financial_year_closes SET profit = 1 WHERE id = ${c.id}`)).rejects.toThrow();
    await expect(db().execute(sql`DELETE FROM financial_year_closes WHERE id = ${c.id}`)).rejects.toThrow();
  });
});

describe("reopening", () => {
  it("only the latest closed year, with a reason", async () => {
    const [y24] = await db().select().from(schema.financialYearCloses).where(sql`year_end = '2024-12-31'`);
    await expect(reopenFinancialYear(director, y24.id, "Audit adjustment")).rejects.toThrow(/Reopen the year ended 31/);
    const [y25] = await db().select().from(schema.financialYearCloses).where(sql`year_end = '2025-12-31'`);
    await expect(reopenFinancialYear(director, y25.id, " ")).rejects.toThrow(/reason/);
    expect((await yearEndStatus("2024-12-31")).canReopen).toBe(false);
    expect((await yearEndStatus("2025-12-31")).canReopen).toBe(true);
  });

  it("reverses the allocation, moves the lock back, and the year can be closed again", async () => {
    const [y25] = await db().select().from(schema.financialYearCloses).where(sql`year_end = '2025-12-31'`);
    const r = await reopenFinancialYear(director, y25.id, "Late supplier invoice for December");
    expect(r.lockDate).toBe("2024-12-31");
    expect(r.reversalEntryNo).toBeTruthy();
    expect(await balanceOf("3301")).toBeCloseTo(-550, 2);
    expect(await balanceOf("3200")).toBeCloseTo(500, 2);
    await expect(db().execute(sql`UPDATE financial_year_closes SET reopen_reason = 'x' WHERE id = ${y25.id}`)).rejects.toThrow();

    await jn("2025-12-28", "Late supplier invoice", "6110", "1010", 0.01);
    const again = await closeFinancialYear(fm, "2025-12-31");
    expect(Number(again.profit)).toBe(2000);
    expect(again.allocations.map((a) => a.amount)).toEqual(["1000.00", "600.00", "400.00"]);
    const hist = (await closeHistory()).filter((h) => h.yearEnd === "2025-12-31");
    expect(hist.map((h) => !!h.reopenedAt)).toEqual([false, true]);
    const entries = await db().execute(sql`SELECT source_event FROM journal_entries WHERE source_type = 'year_end_close' AND source_id = 'FY2025-12-31' ORDER BY entry_no`);
    expect((entries.rows as { source_event: string }[]).map((e) => e.source_event)).toEqual(["close:1", "close:1:reversal", "close:2"]);
    expect((await balanceSheet("2025-12-31")).difference).toBe(0);
  });
});
