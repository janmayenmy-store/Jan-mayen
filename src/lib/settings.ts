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
