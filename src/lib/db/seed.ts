/**
 * Seeds reference data: chart of accounts, expense categories, tax codes, gateway fee rules,
 * a default bank account, an ERP warehouse, pay items, leave types and a DRAFT statutory rule set.
 * Idempotent — safe to run repeatedly.
 * Contains NO business transactions: all operational data comes from Shopify, Buffer or user entry.
 */
import { eq } from "drizzle-orm";
import { closeDb, db, schema, type DbOrTx } from "./index";
import { ASSET_CATEGORIES, CHART_OF_ACCOUNTS, EXPENSE_CATEGORIES, GATEWAY_FEE_RULES, LEAVE_TYPES, PAY_ITEM_TYPES, SYSTEM_EXPENSE_CODES, TAX_CODES } from "./seed-data";
import { DEFAULT_RULES_EFFECTIVE, DEFAULT_RULES_NAME, SOURCES, defaultRules } from "../services/payroll/default-rules";

export async function seedReferenceData(tx: DbOrTx = db()) {
  for (const a of CHART_OF_ACCOUNTS) {
    await tx
      .insert(schema.accounts)
      .values({ ...a, cashFlowCategory: a.cashFlowCategory ?? "operating", isSystem: a.type !== "expense" || SYSTEM_EXPENSE_CODES.has(a.code) })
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
  for (const c of ASSET_CATEGORIES) {
    await tx
      .insert(schema.assetCategories)
      .values({
        name: c.name,
        costAccountId: byCode.get(c.costAccount)!,
        accumulatedAccountId: byCode.get(c.accumulatedAccount)!,
        expenseAccountId: byCode.get(c.expenseAccount)!,
        defaultLifeMonths: c.lifeMonths,
      })
      .onConflictDoNothing({ target: schema.assetCategories.name });
  }
  for (const t of TAX_CODES) await tx.insert(schema.taxCodes).values(t).onConflictDoNothing({ target: schema.taxCodes.code });
  for (const g of GATEWAY_FEE_RULES) await tx.insert(schema.gatewayFeeRules).values(g).onConflictDoNothing({ target: schema.gatewayFeeRules.gateway });

  const banks = await tx.select({ id: schema.bankAccounts.id }).from(schema.bankAccounts).limit(1);
  if (banks.length === 0) {
    await tx.insert(schema.bankAccounts).values({ name: "Operating Account", accountId: byCode.get("1010")! });
  }
  for (const t of PAY_ITEM_TYPES) {
    await tx
      .insert(schema.payItemTypes)
      .values({ epf: false, socso: false, eis: false, hrd: false, pcb: "normal", ...t })
      .onConflictDoNothing({ target: schema.payItemTypes.code });
  }
  for (const l of LEAVE_TYPES) await tx.insert(schema.leaveTypes).values(l).onConflictDoNothing({ target: schema.leaveTypes.code });
  // A draft statutory rule set to start from. It must be verified before any payroll run can be approved.
  const ruleSets = await tx.select({ id: schema.statutoryRuleSets.id }).from(schema.statutoryRuleSets).limit(1);
  if (ruleSets.length === 0) {
    await tx.insert(schema.statutoryRuleSets).values({ name: DEFAULT_RULES_NAME, effectiveFrom: DEFAULT_RULES_EFFECTIVE, rules: defaultRules(), sources: SOURCES, status: "draft" });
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

const isMain = process.argv[1] && /(^|[\\/])seed\.(ts|mjs|js)$/.test(process.argv[1]);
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
