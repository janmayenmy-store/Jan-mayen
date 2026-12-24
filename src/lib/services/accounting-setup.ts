/**
 * Chart of accounts and bank account maintenance.
 *
 * System accounts are referenced by code in automatic postings, so their code, type and subtype are fixed;
 * they can be renamed and described. Accounts with postings cannot change type (it would move history
 * between statements); they are deactivated instead of deleted.
 */
import { and, eq, sql } from "drizzle-orm";
import { z } from "zod";
import { db, schema } from "@/lib/db";
import { audit } from "@/lib/audit";
import { AccountingError } from "./accounting";
import { clearAccountCache } from "./ledger";

/** Statement placement for each account type. The P&L and balance sheet group by these subtypes. */
export const SUBTYPES: Record<string, { value: string; label: string }[]> = {
  asset: [
    { value: "bank", label: "Bank or cash" },
    { value: "clearing", label: "Clearing (money in transit)" },
    { value: "receivable", label: "Receivable" },
    { value: "inventory", label: "Inventory" },
    { value: "other_current", label: "Other current asset" },
    { value: "fixed_asset", label: "Fixed asset" },
  ],
  liability: [
    { value: "payable", label: "Payable" },
    { value: "accrual", label: "Accrual" },
    { value: "tax_payable", label: "Tax payable" },
    { value: "statutory_payable", label: "Statutory payable" },
    { value: "other_current", label: "Other current liability" },
    { value: "loan", label: "Loan" },
  ],
  equity: [
    { value: "capital", label: "Capital" },
    { value: "partner_current", label: "Partner current account" },
    { value: "drawings", label: "Drawings" },
    { value: "retained_earnings", label: "Retained earnings" },
    { value: "opening_balance", label: "Opening balance" },
  ],
  income: [
    { value: "revenue", label: "Sales revenue" },
    { value: "revenue_contra", label: "Sales deduction (returns, discounts)" },
    { value: "shipping_income", label: "Shipping income" },
    { value: "other_income", label: "Other income" },
  ],
  expense: [
    { value: "cogs", label: "Cost of sales" },
    { value: "marketing", label: "Marketing" },
    { value: "opex", label: "Operating expense" },
    { value: "tax", label: "Tax expense" },
  ],
};

const CODE_RANGE: Record<string, [number, number]> = { asset: [1000, 1999], liability: [2000, 2999], equity: [3000, 3999], income: [4000, 4999], expense: [5000, 7999] };

/** `group` is "type:subtype", e.g. "expense:opex", so one choice sets both and they cannot disagree. */
export const accountInput = z
  .object({
    code: z.string().trim().regex(/^\d{4}$/, "Use a 4-digit code"),
    name: z.string().trim().min(2, "Enter a name").max(120),
    group: z.string().trim().min(1, "Choose where it appears in the statements"),
    cashFlowCategory: z.enum(["cash", "operating", "investing", "financing"]).optional().nullable(),
    description: z.string().trim().max(500).optional().nullable(),
  })
  .transform((v, ctx) => {
    const [type, subtype] = v.group.split(":") as [keyof typeof CODE_RANGE, string];
    if (!CODE_RANGE[type] || !SUBTYPES[type]?.some((s) => s.value === subtype)) {
      ctx.addIssue({ code: "custom", path: ["group"], message: "Choose a statement group" });
      return z.NEVER;
    }
    const [lo, hi] = CODE_RANGE[type];
    const n = Number(v.code);
    if (n < lo || n > hi) {
      ctx.addIssue({ code: "custom", path: ["code"], message: `${type[0].toUpperCase()}${type.slice(1)} codes run from ${lo} to ${hi}` });
      return z.NEVER;
    }
    return { code: v.code, name: v.name, type: type as "asset" | "liability" | "equity" | "income" | "expense", subtype, cashFlowCategory: v.cashFlowCategory, description: v.description };
  });

/** Cash-flow treatment follows from the group unless set: bank → cash, fixed assets → investing, loans and capital → financing. */
function defaultCashFlow(type: string, subtype: string): "cash" | "operating" | "investing" | "financing" {
  if (subtype === "bank") return "cash";
  if (subtype === "fixed_asset") return "investing";
  if (subtype === "loan" || subtype === "capital" || subtype === "partner_current" || subtype === "drawings") return "financing";
  return "operating";
}

export async function createAccount(userId: string, raw: unknown) {
  const v = accountInput.parse(raw);
  const [row] = await db()
    .insert(schema.accounts)
    .values({ code: v.code, name: v.name, type: v.type, subtype: v.subtype, cashFlowCategory: v.cashFlowCategory ?? defaultCashFlow(v.type, v.subtype), description: v.description || null })
    .returning();
  clearAccountCache();
  await audit({ userId, action: "accounting.account.create", entityType: "account", entityId: row.id, summary: `${row.code} ${row.name}`, after: row });
  return row;
}

export const accountUpdate = z.object({
  name: z.string().trim().min(2).max(120).optional(),
  description: z.string().trim().max(500).optional().nullable(),
  subtype: z.string().trim().optional(),
  isActive: z.boolean().optional(),
});

export async function updateAccount(userId: string, id: string, raw: unknown) {
  const v = accountUpdate.parse(raw);
  return db().transaction(async (tx) => {
    const [acc] = await tx.select().from(schema.accounts).where(eq(schema.accounts.id, id)).for("update").limit(1);
    if (!acc) throw new AccountingError("Account not found");
    const patch: Partial<typeof schema.accounts.$inferInsert> = {};
    if (v.name !== undefined) patch.name = v.name;
    if (v.description !== undefined) patch.description = v.description || null;
    if (v.subtype !== undefined && v.subtype !== acc.subtype) {
      if (acc.isSystem) throw new AccountingError("System accounts keep their statement group; automatic postings depend on it.");
      if (!SUBTYPES[acc.type].some((s) => s.value === v.subtype)) throw new AccountingError("Not a valid group for this account type");
      patch.subtype = v.subtype;
    }
    if (v.isActive !== undefined && v.isActive !== acc.isActive) {
      if (!v.isActive) {
        if (acc.isSystem) throw new AccountingError("System accounts cannot be deactivated; automatic postings use them.");
        const [{ bal }] = (
          await tx.execute(sql`SELECT COALESCE(SUM(jl.debit - jl.credit), 0) AS bal FROM journal_lines jl JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.account_id = ${id} AND je.status = 'posted'`)
        ).rows as { bal: string }[];
        if (Math.abs(Number(bal)) >= 0.005) throw new AccountingError(`The account has a balance of RM ${Number(bal).toFixed(2)}. Move the balance with a journal before deactivating it.`);
        const [inUse] = await tx
          .select({ id: schema.expenseCategories.id })
          .from(schema.expenseCategories)
          .where(and(eq(schema.expenseCategories.accountId, id), eq(schema.expenseCategories.isActive, true)))
          .limit(1);
        if (inUse) throw new AccountingError("An active expense category posts to this account. Change or deactivate the category first.");
      }
      patch.isActive = v.isActive;
    }
    if (!Object.keys(patch).length) return acc;
    const [row] = await tx.update(schema.accounts).set(patch).where(eq(schema.accounts.id, id)).returning();
    // Marketing spend follows the account, so its categories follow a change of statement group.
    if (patch.subtype) await tx.update(schema.expenseCategories).set({ isMarketing: patch.subtype === "marketing" }).where(eq(schema.expenseCategories.accountId, id));
    clearAccountCache();
    await audit({ userId, action: "accounting.account.update", entityType: "account", entityId: id, summary: `${acc.code} ${row.name}`, before: acc, after: row }, tx);
    return row;
  });
}

/* ───────────── Bank accounts ───────────── */

export const bankAccountInput = z.object({
  name: z.string().trim().min(2, "Enter a name").max(80),
  bankName: z.string().trim().max(80).optional().nullable(),
  /** Last digits only; the full account number is never stored. */
  accountNoMasked: z
    .string()
    .trim()
    .max(20)
    .optional()
    .nullable()
    .transform((s) => (s ? s.replace(/\s+/g, "") : s))
    .refine((s) => !s || !/\d{7,}/.test(s), "Store only the last 4 digits, e.g. ****1234"),
  /** An unlinked bank-group GL account code, or "new" to create the next free 10xx account. */
  accountCode: z.string().trim().min(1),
});

/** Bank-group GL accounts that no bank account uses yet. */
export async function unlinkedBankGlAccounts() {
  return (
    await db().execute(sql`
      SELECT a.code, a.name FROM accounts a
      WHERE a.subtype = 'bank' AND a.is_active AND a.code <> '1000'
        AND NOT EXISTS (SELECT 1 FROM bank_accounts b WHERE b.account_id = a.id)
      ORDER BY a.code
    `)
  ).rows as { code: string; name: string }[];
}

export async function createBankAccount(userId: string, raw: unknown) {
  const v = bankAccountInput.parse(raw);
  return db().transaction(async (tx) => {
    let accountId: string;
    if (v.accountCode === "new") {
      const used = (await tx.execute(sql`SELECT code FROM accounts WHERE code BETWEEN '1011' AND '1019'`)).rows.map((r) => (r as { code: string }).code);
      const free = Array.from({ length: 9 }, (_, i) => String(1011 + i)).find((c) => !used.includes(c));
      if (!free) throw new AccountingError("Codes 1011–1019 are all in use. Add the bank GL account in the chart of accounts, then link it here.");
      const [acc] = await tx.insert(schema.accounts).values({ code: free, name: `Bank — ${v.name}`, type: "asset", subtype: "bank", cashFlowCategory: "cash" }).returning();
      accountId = acc.id;
      clearAccountCache();
    } else {
      const [acc] = await tx.select().from(schema.accounts).where(eq(schema.accounts.code, v.accountCode)).limit(1);
      if (!acc || acc.subtype !== "bank" || acc.type !== "asset") throw new AccountingError("Choose a GL account in the bank group");
      if (acc.code === "1000") throw new AccountingError("1000 is cash on hand, not a bank account");
      const [taken] = await tx.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).where(eq(schema.bankAccounts.accountId, acc.id)).limit(1);
      if (taken) throw new AccountingError("Another bank account already uses that GL account");
      accountId = acc.id;
    }
    const [row] = await tx.insert(schema.bankAccounts).values({ name: v.name, bankName: v.bankName || null, accountNoMasked: v.accountNoMasked || null, accountId }).returning();
    await audit({ userId, action: "accounting.bank_account.create", entityType: "bank_account", entityId: row.id, summary: v.name }, tx);
    return row;
  });
}

export const bankAccountUpdate = z.object({
  name: z.string().trim().min(2).max(80).optional(),
  bankName: z.string().trim().max(80).optional().nullable(),
  accountNoMasked: bankAccountInput.shape.accountNoMasked,
  isActive: z.boolean().optional(),
});

export async function updateBankAccount(userId: string, id: string, raw: unknown) {
  const v = bankAccountUpdate.parse(raw);
  const [before] = await db().select().from(schema.bankAccounts).where(eq(schema.bankAccounts.id, id)).limit(1);
  if (!before) throw new AccountingError("Bank account not found");
  const patch: Partial<typeof schema.bankAccounts.$inferInsert> = {};
  if (v.name !== undefined) patch.name = v.name;
  if (v.bankName !== undefined) patch.bankName = v.bankName || null;
  if (v.accountNoMasked !== undefined) patch.accountNoMasked = v.accountNoMasked || null;
  if (v.isActive !== undefined) patch.isActive = v.isActive;
  if (!Object.keys(patch).length) return before;
  const [row] = await db().update(schema.bankAccounts).set(patch).where(eq(schema.bankAccounts.id, id)).returning();
  await audit({ userId, action: "accounting.bank_account.update", entityType: "bank_account", entityId: id, summary: row.name, before, after: row });
  return row;
}
