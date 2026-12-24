/**
 * Phase 3 reporting: trial balance with opening, movement and closing columns; the general ledger with running
 * balances; comparative columns on the statements. Two financial years of manual journals (calendar years):
 *   FY2025: capital 10,000; other income 3,000; rent 1,000 → profit 2,000.
 *   FY2026: other income 500 (1 Feb); rent 200 (1 Mar) → profit 300 to date.
 */
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { createManualJournal } from "@/lib/services/accounting";
import { closingBalances, trialBalance, trialBalanceMovements } from "@/lib/services/analytics/finance";
import { generalLedger, generalLedgerDoc } from "@/lib/services/general-ledger";
import { monthsWithin, statementDoc, yearEarlier } from "@/lib/services/statement-docs";
import { resetDatabase } from "../helpers/db";

let userId: string;
const jn = (date: string, description: string, dr: string, cr: string, amount: number) =>
  createManualJournal(userId, { date, description, lines: [{ accountCode: dr, debit: amount }, { accountCode: cr, credit: amount }] });

beforeAll(async () => {
  await resetDatabase();
  const [u] = await db().insert(schema.users).values({ email: "p3@example.com", name: "P3", role: "accountant", passwordHash: "x" }).returning();
  userId = u.id;
  await jn("2025-03-01", "Partners' capital", "1010", "3000", 10000);
  await jn("2025-06-15", "Consulting income", "1010", "4900", 3000);
  await jn("2025-09-10", "Rent", "6110", "1010", 1000);
  await jn("2026-02-01", "Consulting income", "1010", "4900", 500);
  await jn("2026-03-01", "Rent", "6110", "1010", 200);
});

afterAll(async () => {
  await closeDb();
});

const row = <T extends { code: string }>(rows: T[], code: string) => rows.find((r) => r.code === code);

describe("trial balance on the reporting basis", () => {
  it("income and expense restart each year and the earlier year's profit sits in retained earnings", async () => {
    const dec = await trialBalance("2025-12-31");
    expect(row(dec.rows, "4900")?.credit).toBe(3000);
    expect(row(dec.rows, "6110")?.debit).toBe(1000);
    expect(row(dec.rows, "3200")).toBeUndefined();
    expect(dec.balanced).toBe(true);

    const jan = await trialBalance("2026-01-01");
    expect(row(jan.rows, "3200")?.credit).toBe(2000);
    expect([row(jan.rows, "4900")?.credit, row(jan.rows, "6110")?.debit]).toEqual([0, 0]);
    expect(jan.balanced).toBe(true);
  });

  it("shows opening balances, the period's debits and credits, and closing balances", async () => {
    const tb = await trialBalanceMovements({ start: "2026-01-01", end: "2026-03-31" });
    expect(tb.cutTo).toBeNull();
    expect(tb.balanced).toBe(true);
    const r = (code: string) => {
      const x = row(tb.rows, code)!;
      return [x.openingSen, x.debitSen, x.creditSen, x.closingSen].map((v) => v / 100);
    };
    expect(r("1010")).toEqual([12000, 500, 200, 12300]);
    expect(r("3000")).toEqual([-10000, 0, 0, -10000]);
    expect(r("3200")).toEqual([-2000, 0, 0, -2000]);
    expect(r("4900")).toEqual([0, 0, 500, -500]);
    expect(r("6110")).toEqual([0, 200, 0, 200]);
    expect(tb.totals.openingDebitSen).toBe(1200000);
    expect(tb.totals.closingDebitSen).toBe(tb.totals.closingCreditSen);

    // Mid-year: income and expense open with the year to date.
    const mar = await trialBalanceMovements({ start: "2026-03-01", end: "2026-03-31" });
    expect(row(mar.rows, "4900")!.openingSen).toBe(-50000);
    expect(row(mar.rows, "6110")!.debitSen).toBe(20000);
  });

  it("stops at the end of the financial year when the dates cross it", async () => {
    const tb = await trialBalanceMovements({ start: "2025-12-01", end: "2026-01-31" });
    expect(tb.cutTo).toBe("2025-12-31");
    expect(tb.period).toEqual({ start: "2025-12-01", end: "2025-12-31" });
    expect(tb.balanced).toBe(true);
  });
});

describe("general ledger", () => {
  it("runs the balance line by line and carries income to retained earnings at the year end", async () => {
    const gl = await generalLedger({ from: "2025-12-01", to: "2026-02-28", account: "4900" });
    const a = gl.accounts[0];
    expect(gl.yearStarts).toEqual(["2026-01-01"]);
    expect(a.openingSen).toBe(-300000);
    expect(a.lines.map((l) => [l.date, l.debitSen, l.creditSen, l.balanceSen, !!l.carried])).toEqual([
      ["2025-12-31", 300000, 0, 0, true],
      ["2026-02-01", 0, 50000, -50000, false],
    ]);
    expect([a.debitSen, a.creditSen, a.carriedSen, a.closingSen]).toEqual([0, 50000, 300000, -50000]);
    expect(a.lines[1].entryNo).toMatch(/^JE/);
    expect(a.lines[1].source).toBe("Manual journal");

    const re = (await generalLedger({ from: "2025-12-01", to: "2026-02-28", account: "3200" })).accounts[0];
    expect(re.openingSen).toBe(0);
    expect(re.lines.map((l) => [l.date, l.creditSen, l.balanceSen, !!l.carried])).toEqual([["2026-01-01", 200000, -200000, true]]);
    expect(re.closingSen).toBe(-200000);
  });

  it("agrees with the trial balance for every account", async () => {
    const gl = await generalLedger({ from: "2025-06-01", to: "2026-02-28" });
    const tb = await closingBalances("2026-02-28");
    for (const a of gl.accounts) expect([a.code, a.closingSen]).toEqual([a.code, row(tb, a.code)?.netSen ?? 0]);
    expect(gl.accounts.reduce((s, a) => s + a.closingSen, 0)).toBe(0);
    expect(gl.accounts.map((a) => a.code)).toEqual(["1010", "3000", "3200", "4900", "6110"]);
  });

  it("exports every account with opening and closing rows", async () => {
    const doc = await generalLedgerDoc({ from: "2026-01-01", to: "2026-03-31" });
    const rows = doc.sheets[0].rows;
    const headings = rows.filter((r) => r.kind === "heading").map((r) => String(r.description).slice(0, 4));
    expect(headings).toEqual(["1010", "3000", "3200", "4900", "6110"]);
    const closing1010 = rows.find((r) => r.kind === "total" && String(r.description).endsWith("1010"));
    expect(closing1010?.balance).toBe(12300);
  });
});

describe("comparative columns", () => {
  it("splits the profit and loss month by month with a total", async () => {
    const doc = await statementDoc("pl", { start: "2026-01-01", end: "2026-03-31" }, "months");
    const cols = doc.sheets[0].columns.map((c) => c.label);
    expect(cols).toEqual(["Section", "Account", "Jan 2026", "Feb 2026", "Mar 2026", "Total"]);
    const net = doc.sheets[0].rows.find((r) => r.section === "Net profit")!;
    expect([net.m1, net.m2, net.m3, net.amount]).toEqual([0, 500, -200, 300]);
  });

  it("keeps lines that exist only in the comparison period", async () => {
    const doc = await statementDoc("pl", { start: "2026-06-01", end: "2026-09-30" }, "last_year");
    const rows = doc.sheets[0].rows;
    const income = rows.find((r) => r.code === "4900")!;
    const rent = rows.find((r) => r.code === "6110")!;
    expect([income.amount, income.compare]).toEqual([0, 3000]);
    expect([rent.amount, rent.compare]).toEqual([0, -1000]);
    const net = rows.find((r) => r.section === "Net profit")!;
    expect([net.amount, net.compare]).toEqual([0, 2000]);
    // Lines stay in statement order: other income before operating expenses before the net profit total.
    expect(rows.indexOf(income)).toBeLessThan(rows.indexOf(rent));
    expect(rows.indexOf(rent)).toBeLessThan(rows.indexOf(net));
    expect(doc.kpis[2]).toMatchObject({ label: "Net profit", value: 0, previous: 2000 });
  });

  it("compares the balance sheet with the last financial year end", async () => {
    const doc = await statementDoc("bs", { start: "2026-03-31", end: "2026-03-31" }, "year_end");
    expect(doc.sheets[0].columns.map((c) => c.key)).toEqual(["section", "account", "amount", "compare"]);
    const rows = doc.sheets[0].rows;
    const bank = rows.find((r) => r.code === "1010")!;
    expect([bank.amount, bank.compare]).toEqual([12300, 12000]);
    const total = rows.find((r) => r.section === "Total equity")!;
    expect([total.amount, total.compare]).toEqual([12300, 12000]);
  });

  it("lays out the trial balance with opening, movement and closing columns", async () => {
    const doc = await statementDoc("tb", { start: "2026-01-01", end: "2026-03-31" });
    expect(doc.sheets[0].columns.map((c) => c.label)).toEqual(["Account", "Opening Dr", "Opening Cr", "Debits", "Credits", "Closing Dr", "Closing Cr"]);
    const total = doc.sheets[0].rows.at(-1)!;
    expect([total.openingDebit, total.openingCredit, total.closingDebit, total.closingCredit]).toEqual([12000, 12000, 12500, 12500]);
  });

  it("works out comparison dates", () => {
    expect(yearEarlier("2028-02-29")).toBe("2027-02-28");
    expect(monthsWithin({ start: "2026-01-15", end: "2026-03-10" })).toEqual([
      { start: "2026-01-15", end: "2026-01-31", label: "Jan 2026" },
      { start: "2026-02-01", end: "2026-02-28", label: "Feb 2026" },
      { start: "2026-03-01", end: "2026-03-10", label: "Mar 2026" },
    ]);
  });
});
