/**
 * Seeds reference data: chart of accounts, expense categories, tax codes, gateway fee rules,
 * a default bank account and an ERP warehouse. Idempotent — safe to run repeatedly.
 * Contains NO business transactions: all operational data comes from Shopify, Buffer or user entry.
 */
import { eq } from "drizzle-orm";
import { closeDb, db, schema, type DbOrTx } from "./index";
import { CHART_OF_ACCOUNTS, EXPENSE_CATEGORIES, GATEWAY_FEE_RULES, TAX_CODES } from "./seed-data";

export async function seedReferenceData(tx: DbOrTx = db()) {
  for (const a of CHART_OF_ACCOUNTS) {
    await tx
      .insert(schema.accounts)
      .values({ ...a, cashFlowCategory: a.cashFlowCategory ?? "operating", isSystem: true })
      .onConflictDoNothing({ target: schema.accounts.code });
  }
  const accounts = await tx.select({ id: schema.accounts.id, code: schema.accounts.code }).from(schema.accounts);
  const byCode = new Map(accounts.map((a) => [a.code, a.id]));

  for (const c of EXPENSE_CATEGORIES) {
    await tx
      .insert(schema.expenseCategories)
      .values({ name: c.name, accountId: byCode.get(c.accountCode)!, isMarketing: !!c.isMarketing })
      .onConflictDoNothing({ target: schema.expenseCategories.name });
  }
  for (const t of TAX_CODES) await tx.insert(schema.taxCodes).values(t).onConflictDoNothing({ target: schema.taxCodes.code });
  for (const g of GATEWAY_FEE_RULES) await tx.insert(schema.gatewayFeeRules).values(g).onConflictDoNothing({ target: schema.gatewayFeeRules.gateway });

  const banks = await tx.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).limit(1);
  if (banks.length === 0) {
    await tx.insert(schema.bankAccounts).values({ name: "Operating Account", accountId: byCode.get("1010")! });
  }
  const erpWh = await tx.select({ id: schema.warehouses.id }).from(schema.warehouses).where(eq(schema.warehouses.code, "ERP-MAIN")).limit(1);
  if (erpWh.length === 0) {
    await tx.insert(schema.warehouses).values({
      code: "ERP-MAIN",
      name: "Back-room / Offline Stock",
      type: "erp",
      address: "ERP-managed stock not listed on Shopify (e.g. reserve, samples, damaged holding).",
    });
  }
}

const isMain = process.argv[1] && /seed\.(ts|mjs|js)$/.test(process.argv[1]);
if (isMain) {
  seedReferenceData()
    .then(async () => {
      console.log("[seed] reference data ready");
      await closeDb();
    })
    .catch(async (err) => {
      console.error("[seed] failed:", err);
      await closeDb();
      process.exit(1);
    });
}
