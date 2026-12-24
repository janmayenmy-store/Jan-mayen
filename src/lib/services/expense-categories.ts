/**
 * Expense categories: the list people choose from when they record an expense or a staff claim. Each category
 * posts to one expense account. Adding a category under a code the chart does not have yet creates that account.
 *
 * Whether a category is marketing spend follows its account's statement group, because ROAS, CPA and the P&L's
 * marketing line all read the ledger by account.
 */
import { and, asc, eq, ne, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { audit } from "@/lib/audit";
import { expenseGroupFor, expenseSubtypeFor } from "@/lib/expense-groups";
import { AccountingError } from "./accounting";
import { clearAccountCache } from "./ledger";

export const expenseCategoryInput = z.object({
  code: z.string().trim().regex(/^\d{4}$/, "Use a 4-digit account code, e.g. 6260"),
  name: z.string().trim().min(2, "Enter a name").max(120),
  /** Used only when the code is new: puts the new account in the Marketing statement group. */
  isMarketing: z.boolean().optional().nullable(),
});

export const expenseCategoryUpdate = z.object({
  name: z.string().trim().min(2, "Enter a name").max(120).optional(),
  isActive: z.boolean().optional(),
});

/** Codes a new expense account may take from this screen. 7000s are tax expense, set up in the chart of accounts. */
const NEW_CODE_RANGE = [5000, 6999] as const;

export async function listExpenseCategories() {
  const r = await db().execute(sql`
    SELECT c.id, c.name, c.is_active, a.id AS account_id, a.code, a.name AS account_name, a.subtype, a.type,
           a.is_active AS account_active, a.is_system,
           (SELECT COUNT(*) FROM expenses e WHERE e.category_id = c.id)::int AS expenses,
           (SELECT COUNT(*) FROM expense_claims x WHERE x.category_id = c.id)::int AS claims
    FROM expense_categories c JOIN accounts a ON a.id = c.account_id
    ORDER BY a.code, c.name
  `);
  return (
    r.rows as {
      id: string;
      name: string;
      is_active: boolean;
      account_id: string;
      code: string;
      account_name: string;
      subtype: string;
      type: string;
      account_active: boolean;
      is_system: boolean;
      expenses: number;
      claims: number;
    }[]
  ).map((x) => ({
    id: x.id,
    name: x.name,
    isActive: x.is_active,
    code: x.code,
    accountName: x.account_name,
    accountActive: x.account_active,
    isSystemAccount: x.is_system,
    isMarketing: x.subtype === "marketing",
    isCostOfSales: x.subtype === "cogs",
    group: x.type === "expense" ? expenseGroupFor(x.code) : { prefix: "", code: "", label: "Not an expense account" },
    uses: x.expenses + x.claims,
  }));
}

export async function createExpenseCategory(userId: string, raw: unknown) {
  const v = expenseCategoryInput.parse(raw);
  return db().transaction(async (tx) => {
    const [taken] = await tx.select({ id: schema.expenseCategories.id }).from(schema.expenseCategories).where(sql`lower(${schema.expenseCategories.name}) = lower(${v.name})`).limit(1);
    if (taken) throw new AccountingError(`A category named "${v.name}" already exists`);

    let [account] = await tx.select().from(schema.accounts).where(eq(schema.accounts.code, v.code)).limit(1);
    let createdAccount = false;
    if (account) {
      if (account.type !== "expense") throw new AccountingError(`${account.code} ${account.name} is not an expense account`);
      if (!account.isActive) throw new AccountingError(`${account.code} ${account.name} is inactive. Reactivate it in the chart of accounts first.`);
      if (v.isMarketing != null && v.isMarketing !== (account.subtype === "marketing")) {
        throw new AccountingError(
          `${account.code} ${account.name} is ${account.subtype === "marketing" ? "" : "not "}in the Marketing statement group. ` +
            "Marketing spend follows the account: change its statement group in the chart of accounts, or leave the box as it is.",
        );
      }
    } else {
      const n = Number(v.code);
      if (n < NEW_CODE_RANGE[0] || n > NEW_CODE_RANGE[1]) {
        throw new AccountingError(`New expense codes run from ${NEW_CODE_RANGE[0]} to ${NEW_CODE_RANGE[1]}. Other accounts are added in the chart of accounts.`);
      }
      if (v.code.startsWith("5") && v.isMarketing) throw new AccountingError("5000s are cost of sales, not marketing. Use a code in 6400–6499 for marketing spend.");
      [account] = await tx
        .insert(schema.accounts)
        .values({ code: v.code, name: v.name, type: "expense", subtype: expenseSubtypeFor(v.code, !!v.isMarketing), cashFlowCategory: "operating" })
        .returning();
      createdAccount = true;
      clearAccountCache();
      await audit({ userId, action: "accounting.account.create", entityType: "account", entityId: account.id, summary: `${account.code} ${account.name} (from expense categories)`, after: account }, tx);
    }

    const [row] = await tx
      .insert(schema.expenseCategories)
      .values({ name: v.name, accountId: account.id, isMarketing: account.subtype === "marketing" })
      .returning();
    await audit({ userId, action: "accounting.expense_category.create", entityType: "expense_category", entityId: row.id, summary: `${v.name} → ${account.code}`, after: row }, tx);
    return { category: row, account, createdAccount };
  });
}

export async function updateExpenseCategory(userId: string, id: string, raw: unknown) {
  const v = expenseCategoryUpdate.parse(raw);
  return db().transaction(async (tx) => {
    const [cat] = await tx.select().from(schema.expenseCategories).where(eq(schema.expenseCategories.id, id)).for("update").limit(1);
    if (!cat) throw new AccountingError("Category not found");
    const patch: Partial<typeof schema.expenseCategories.$inferInsert> = {};
    if (v.name !== undefined && v.name !== cat.name) {
      const [taken] = await tx
        .select({ id: schema.expenseCategories.id })
        .from(schema.expenseCategories)
        .where(and(sql`lower(${schema.expenseCategories.name}) = lower(${v.name})`, ne(schema.expenseCategories.id, id)))
        .limit(1);
      if (taken) throw new AccountingError(`A category named "${v.name}" already exists`);
      patch.name = v.name;
    }
    if (v.isActive !== undefined && v.isActive !== cat.isActive) {
      if (v.isActive) {
        const [acc] = await tx.select({ isActive: schema.accounts.isActive, code: schema.accounts.code }).from(schema.accounts).where(eq(schema.accounts.id, cat.accountId)).limit(1);
        if (!acc?.isActive) throw new AccountingError(`Account ${acc?.code ?? ""} is inactive. Reactivate it in the chart of accounts first.`);
      }
      patch.isActive = v.isActive;
    }
    if (!Object.keys(patch).length) return cat;
    const [row] = await tx.update(schema.expenseCategories).set(patch).where(eq(schema.expenseCategories.id, id)).returning();
    await audit(
      {
        userId,
        action: "accounting.expense_category.update",
        entityType: "expense_category",
        entityId: id,
        summary: patch.isActive === false ? `${row.name} deactivated` : patch.isActive ? `${row.name} reactivated` : `${cat.name} renamed ${row.name}`,
        before: cat,
        after: row,
      },
      tx,
    );
    return row;
  });
}

/** Active categories for the expense and claim forms, in code order, labelled "6410 Advertising". */
export async function activeExpenseCategoryOptions() {
  const r = await db()
    .select({ id: schema.expenseCategories.id, name: schema.expenseCategories.name, code: schema.accounts.code, isMarketing: schema.expenseCategories.isMarketing })
    .from(schema.expenseCategories)
    .innerJoin(schema.accounts, eq(schema.accounts.id, schema.expenseCategories.accountId))
    .where(eq(schema.expenseCategories.isActive, true))
    .orderBy(asc(schema.accounts.code), asc(schema.expenseCategories.name));
  return r.map((x) => ({ value: x.id, label: `${x.code} ${x.name}`, name: x.name, isMarketing: x.isMarketing }));
}
