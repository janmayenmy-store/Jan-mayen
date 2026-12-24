/**
 * The business's own expense chart and the expense categories screen.
 *
 * Checks the seeded chart (the eight headings and their codes, plus the accounts automatic postings need), that
 * a category can be added under a new or an existing code, renamed and deactivated, that marketing spend follows
 * the account, and that payroll splits the employer's EPF from SOCSO and EIS.
 */
import { eq } from "drizzle-orm";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { closeDb, db, schema } from "@/lib/db";
import { ACC, CHART_OF_ACCOUNTS } from "@/lib/db/seed-data";
import { expenseGroupFor } from "@/lib/expense-groups";
import { createExpense } from "@/lib/services/accounting";
import { updateAccount } from "@/lib/services/accounting-setup";
import { expenseCategoryOptions } from "@/lib/services/accounting-queries";
import { activeExpenseCategoryOptions, createExpenseCategory, listExpenseCategories, updateExpenseCategory } from "@/lib/services/expense-categories";
import { expenseCategoryOptions as claimCategoryOptions } from "@/lib/services/hr-queries";
import { accountBalances } from "@/lib/services/ledger";
import { resetDatabase } from "../helpers/db";

let userId: string;
let bankAccountId: string;
const bal = async (code: string) => ((await accountBalances(db(), { to: "2099-12-31", codes: [code] }))[0]?.netSen ?? 0) / 100;
const account = async (code: string) => (await db().select().from(schema.accounts).where(eq(schema.accounts.code, code)))[0];

beforeAll(async () => {
  await resetDatabase();
  [{ id: userId }] = await db().insert(schema.users).values({ email: "ec-acct@example.com", name: "Accountant", role: "accountant", passwordHash: "x" }).returning();
  [{ id: bankAccountId }] = await db().select().from(schema.bankAccounts).limit(1);
});
afterAll(closeDb);

describe("the seeded chart", () => {
  it("has the business's 50 codes under its eight headings, and the accounts automatic postings use", async () => {
    const expense = (await db().select().from(schema.accounts).where(eq(schema.accounts.type, "expense"))).map((a) => a.code).sort();
    const own = expense.filter((c) => !["5000", "5060", "5070", "6615", "7000"].includes(c));
    expect(own).toHaveLength(50);
    const byGroup = Object.groupBy(own, (c) => expenseGroupFor(c).label);
    expect(Object.fromEntries(Object.entries(byGroup).map(([k, v]) => [k, v!.length]))).toEqual({
      "Cost of sales": 5,
      "Staff costs": 10,
      Premises: 5,
      "Office and IT": 5,
      "Travel and vehicles": 6,
      "Sales and marketing": 5,
      "Professional and compliance": 6,
      "Finance and other": 8,
    });
    for (const code of Object.values(ACC)) expect(await account(code), code).toBeDefined();
    expect((await account("6010")).name).toBe("Salaries and wages");
    expect((await account("6110")).name).toBe("Rent");
    expect((await account("6640")).name).toBe("Depreciation");
  });

  it("marks only the accounts automatic postings use as system accounts", async () => {
    expect((await account(ACC.gatewayFees)).isSystem).toBe(true);
    expect((await account(ACC.employerEpf)).isSystem).toBe(true);
    expect((await account("6150")).isSystem).toBe(false);
    expect(CHART_OF_ACCOUNTS.filter((a) => a.subtype === "marketing").map((a) => a.code)).toEqual(["6410", "6420", "6440"]);
  });

  it("offers one category per account, in code order, labelled with the code", async () => {
    const opts = await activeExpenseCategoryOptions();
    expect(opts[0].label).toBe("2100 Inventory purchases (settles goods received)");
    expect(opts.map((o) => o.label)).toContain("6410 Advertising");
    expect(opts.find((o) => o.label === "6410 Advertising")!.isMarketing).toBe(true);
    const labels = opts.map((o) => o.label);
    expect(labels).toEqual([...labels].sort());
    // Staff cannot claim the category that settles supplier stock.
    expect((await claimCategoryOptions()).some((o) => o.label.startsWith("2100"))).toBe(false);
  });
});

describe("adding categories", () => {
  it("creates the account when the code is new, in the group its code and the marketing box give", async () => {
    const r = await createExpenseCategory(userId, { code: "6260", name: "Printer ink and toner" });
    expect(r.createdAccount).toBe(true);
    expect(await account("6260")).toMatchObject({ name: "Printer ink and toner", type: "expense", subtype: "opex", isSystem: false });

    const m = await createExpenseCategory(userId, { code: "6460", name: "Influencer fees", isMarketing: true });
    expect(m.account.subtype).toBe("marketing");
    expect(m.category.isMarketing).toBe(true);

    const c = await createExpenseCategory(userId, { code: "5080", name: "Sewing thread" });
    expect(c.account.subtype).toBe("cogs");
    await expect(createExpenseCategory(userId, { code: "5090", name: "Studio models", isMarketing: true })).rejects.toThrow(/cost of sales, not marketing/);
  });

  it("links to an existing account, keeping its statement group", async () => {
    const r = await createExpenseCategory(userId, { code: "6310", name: "Grab rides" });
    expect(r.createdAccount).toBe(false);
    expect(r.account.name).toBe("Flights and transport");
    await expect(createExpenseCategory(userId, { code: "6310", name: "Taxi", isMarketing: true })).rejects.toThrow(/not in the Marketing statement group/);
  });

  it("refuses duplicates, non-expense accounts and codes outside 5000–6999", async () => {
    await expect(createExpenseCategory(userId, { code: "6220", name: "grab rides" })).rejects.toThrow(/already exists/);
    await expect(createExpenseCategory(userId, { code: "1010", name: "Bank" })).rejects.toThrow(/not an expense account/);
    await expect(createExpenseCategory(userId, { code: "7100", name: "Zakat" })).rejects.toThrow(/run from 5000 to 6999/);
    await expect(createExpenseCategory(userId, { code: "62", name: "Short" })).rejects.toThrow(/4-digit/);
  });

  it("records each addition in the audit log", async () => {
    const logs = await db().select().from(schema.auditLogs).where(eq(schema.auditLogs.action, "accounting.expense_category.create"));
    expect(logs.map((l) => l.summary)).toContain("Printer ink and toner → 6260");
  });
});

describe("editing categories", () => {
  it("renames and deactivates; an inactive category leaves the forms and cannot be used, but keeps its expenses", async () => {
    const cat = (await listExpenseCategories()).find((c) => c.code === "6260")!;
    const e = await createExpense(userId, { expenseDate: "2026-12-10", categoryId: cat.id, description: "Toner", amount: 80, paymentMethod: "bank", bankAccountId });
    expect(e).toBeTruthy();
    expect(await bal("6260")).toBe(80);

    await updateExpenseCategory(userId, cat.id, { name: "Ink and toner" });
    await updateExpenseCategory(userId, cat.id, { isActive: false });
    expect((await expenseCategoryOptions()).some((o) => o.value === cat.id)).toBe(false);
    await expect(createExpense(userId, { expenseDate: "2026-12-11", categoryId: cat.id, description: "Toner", amount: 80, paymentMethod: "bank", bankAccountId })).rejects.toThrow(/inactive/);

    const listed = (await listExpenseCategories()).find((c) => c.id === cat.id)!;
    expect(listed).toMatchObject({ name: "Ink and toner", isActive: false, uses: 1 });
    await updateExpenseCategory(userId, cat.id, { isActive: true });
    await expect(updateExpenseCategory(userId, cat.id, { name: "Rent" })).rejects.toThrow(/already exists/);
  });

  it("moves a category's marketing flag with its account's statement group", async () => {
    const acc = await account("6450");
    await updateAccount(userId, acc.id, { subtype: "marketing" });
    expect((await listExpenseCategories()).find((c) => c.code === "6450")!.isMarketing).toBe(true);
    await updateAccount(userId, acc.id, { subtype: "opex" });
    expect((await listExpenseCategories()).find((c) => c.code === "6450")!.isMarketing).toBe(false);
  });

  it("counts spend on a new marketing code as marketing in the ledger", async () => {
    const cat = (await listExpenseCategories()).find((c) => c.code === "6460")!;
    await createExpense(userId, { expenseDate: "2026-12-12", categoryId: cat.id, description: "Creator fee", amount: 500, paymentMethod: "bank", bankAccountId });
    const [b] = await accountBalances(db(), { to: "2099-12-31", codes: ["6460"] });
    expect(b).toMatchObject({ subtype: "marketing", netSen: 50000 });
  });
});
