import { eq } from "drizzle-orm";
import { z } from "zod";
import { db, schema, type DbOrTx } from "@/lib/db";

/** Every configurable business rule, with defaults. Stored as JSON per key in the settings table. */
export const SETTINGS_SCHEMAS = {
  company: z.object({
    legalName: z.string().default("JAN MAYEN WORKS PLT"),
    brandName: z.string().default("JAN MAYEN"),
    registrationNo: z.string().default(""), // SSM LLP no.
    tin: z.string().default(""), // LHDN tax identification number
    sstNo: z.string().default(""),
    msicCode: z.string().default(""), // e.g. 47711 retail sale of clothing
    businessActivity: z.string().default("Retail sale of clothing, footwear and accessories"),
    address: z.string().default(""),
    email: z.string().default(""),
    phone: z.string().default(""),
    baseCurrency: z.literal("MYR").default("MYR"),
  }),
  accounting: z.object({
    /** Entries dated on or before this date are rejected by the database. */
    lockDate: z.string().default(""),
    financialYearStartMonth: z.number().int().min(1).max(12).default(1),
    /** Post Shopify orders, refunds and payments to the management ledger automatically. */
    autoPostShopify: z.boolean().default(true),
    sstRegistered: z.boolean().default(false),
    /** The SST-02 return is filed separately for sales tax and for service tax. */
    sstRegisteredFor: z.enum(["sales_tax", "service_tax", "both"]).default("sales_tax"),
    /** Date the registration took effect; the first taxable period starts on it. */
    sstRegisteredFrom: z.string().default(""),
  }),
  /**
   * Postings that need a second person's approval before they reach the ledger. A type with approval on is held
   * when its amount in ringgit is at least the threshold (0 = every one). The person who raised or prepared a
   * document can never approve it. Finance Managers approve up to their limit; Directors and the Super
   * Administrator have no limit.
   */
  approvals: z.object({
    journalsRequireApproval: z.boolean().default(true),
    journalThreshold: z.number().min(0).default(0),
    expensesRequireApproval: z.boolean().default(true),
    expenseThreshold: z.number().min(0).default(1000),
    supplierInvoicesRequireApproval: z.boolean().default(true),
    supplierInvoiceThreshold: z.number().min(0).default(5000),
    paymentsRequireApproval: z.boolean().default(true),
    paymentThreshold: z.number().min(0).default(0),
    /** Voids and reversals of posted documents follow the rule of the document they undo. */
    voidsRequireApproval: z.boolean().default(true),
    financeManagerLimit: z.number().min(0).default(20000),
    /** Expenses paid in cash, by card or bank below this may be recorded as already paid; from it they need a payment voucher. */
    pettyCashLimit: z.number().min(0).default(200),
    /** A supplier or expense payment voucher needs at least one supporting document before it can be submitted. */
    voucherDocumentRequired: z.boolean().default(true),
    /** Roles, besides approvers, whose users may mark an approved voucher as paid (never one they prepared). */
    voucherPayerRoles: z.array(z.string()).default([]),
    /** Approving a payment voucher replaces a signature, so the approver must have two-factor sign-in turned on. */
    voucherApproverTwoFactor: z.boolean().default(true),
  }),
  /**
   * Sign-in security. Roles listed here must turn on two-factor sign-in (an authenticator app code after the
   * password) before they can use the ERP; everyone else may turn it on for themselves.
   */
  security: z.object({
    twoFactorRequiredRoles: z
      .array(z.enum(["super_admin", "director", "finance_manager", "accountant", "auditor", "inventory_manager", "marketing_manager", "operations"]))
      .default(["super_admin", "director", "finance_manager", "accountant"]),
  }),
  inventory: z.object({
    /** off: Shopify locations are read-only mirrors. push: ERP stock changes at Shopify locations are pushed to Shopify as deltas. */
    shopifyStockMode: z.enum(["mirror", "push"]).default("mirror"),
    defaultReorderPoint: z.number().int().min(0).default(3),
    defaultReorderQty: z.number().int().min(0).default(12),
    defaultLeadTimeDays: z.number().int().min(0).default(21),
    deadStockDays: z.number().int().min(1).default(120),
    slowMovingSellThrough: z.number().min(0).max(1).default(0.2),
    agingBucketsDays: z.array(z.number().int().positive()).default([30, 60, 90, 180]),
  }),
  crm: z.object({
    newCustomerDays: z.number().int().positive().default(90),
    atRiskDays: z.number().int().positive().default(120),
    inactiveDays: z.number().int().positive().default(240),
    vipMinSpend: z.number().min(0).default(2000),
    vipTopPercent: z.number().min(0).max(1).default(0.05),
    highValueTopPercent: z.number().min(0).max(1).default(0.2),
    expectedLifespanYears: z.number().positive().default(3),
  }),
  sync: z.object({
    shopifyIntervalMinutes: z.number().int().min(5).default(15),
    bufferIntervalMinutes: z.number().int().min(60).default(360),
    notifyNewOrders: z.boolean().default(true),
  }),
  reports: z.object({
    recipients: z.array(z.string().email()).default([]),
    dailyEnabled: z.boolean().default(true),
    weeklyEnabled: z.boolean().default(true),
    monthlyEnabled: z.boolean().default(true),
  }),
  hr: z.object({
    /** Working days, 0 = Sunday … 6 = Saturday. Used to count leave days. */
    workDays: z.array(z.number().int().min(0).max(6)).default([1, 2, 3, 4, 5]),
    /** Daily rate for unpaid leave = monthly basic ÷ this (Employment Act 1955: 26). */
    unpaidLeaveDivisor: z.number().positive().default(26),
    /** Day of the month salaries are paid; 0 = last day of the month. */
    payDay: z.number().int().min(0).max(31).default(0),
    hrdRegistered: z.boolean().default(false),
    /** HRD Corp levy rate (%): 1 for 10+ Malaysian employees, 0.5 optional for 5–9. */
    hrdRate: z.number().min(0).max(5).default(1),
    /** Reimburse approved expense claims through the next payroll run. */
    claimsViaPayroll: z.boolean().default(true),
    epfEmployerNo: z.string().default(""),
    socsoEmployerNo: z.string().default(""),
    lhdnEmployerNo: z.string().default(""), // employer's E number
    hrdCorpNo: z.string().default(""),
    payslipNote: z.string().default(""),
  }),
  /** LHDN MyInvois e-Invoicing. Credentials are stored encrypted with the other integrations, not here. */
  einvoice: z.object({
    /** Where documents are submitted. Sandbox submissions are tests and can be reset; production ones cannot. */
    environment: z.enum(["sandbox", "production"]).default("sandbox"),
    /** 1.0 is submitted without a digital signature; 1.1 needs the company's signing certificate. */
    documentVersion: z.enum(["1.0", "1.1"]).default("1.0"),
    /** Classification for individual e-Invoices of Shopify orders. 022 = Others. Confirm with your tax agent. */
    orderClassification: z.string().default("022"),
    /** The company's registration scheme on e-Invoices (BRN for an LLP registered with SSM). */
    supplierIdType: z.enum(["BRN", "NRIC", "PASSPORT", "ARMY"]).default("BRN"),
    /** The company's address in the structure MyInvois requires (Settings → Company holds the one-line address for print). */
    address: z
      .object({
        line0: z.string().default(""),
        line1: z.string().default(""),
        line2: z.string().default(""),
        postcode: z.string().default(""),
        city: z.string().default(""),
        state: z.string().default(""),
        country: z.string().default("MYS"),
      })
      .default({ line0: "", line1: "", line2: "", postcode: "", city: "", state: "", country: "MYS" }),
    /** Tourism tax registration number, or NA. */
    ttxNo: z.string().default("NA"),
  }),
  assistant: z.object({
    enabled: z.boolean().default(true),
    model: z.string().default("claude-opus-5-5"),
    effort: z.enum(["low", "medium", "high"]).default("medium"),
  }),
} as const;

export type SettingsKey = keyof typeof SETTINGS_SCHEMAS;
export type Settings<K extends SettingsKey> = z.infer<(typeof SETTINGS_SCHEMAS)[K]>;

export async function getSettings<K extends SettingsKey>(key: K, tx?: DbOrTx): Promise<Settings<K>> {
  const rows = await (tx ?? db()).select().from(schema.settings).where(eq(schema.settings.key, key)).limit(1);
  const parsed = SETTINGS_SCHEMAS[key].safeParse(rows[0]?.value ?? {});
  return (parsed.success ? parsed.data : SETTINGS_SCHEMAS[key].parse({})) as Settings<K>;
}

export async function saveSettings<K extends SettingsKey>(key: K, value: unknown, userId: string | null, tx?: DbOrTx): Promise<Settings<K>> {
  const parsed = SETTINGS_SCHEMAS[key].parse(value) as Settings<K>;
  await (tx ?? db())
    .insert(schema.settings)
    .values({ key, value: parsed as object, updatedBy: userId })
    .onConflictDoUpdate({ target: schema.settings.key, set: { value: parsed as object, updatedAt: new Date(), updatedBy: userId } });
  return parsed;
}
