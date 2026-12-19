import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /** 32 random bytes, base64. Encrypts integration credentials at rest. Generate: openssl rand -base64 32 */
  APP_ENCRYPTION_KEY: z.string().min(40, "APP_ENCRYPTION_KEY must be 32 bytes base64 (openssl rand -base64 32)"),
  /** Public base URL of the ERP, used for webhook callback URLs and links in emails. */
  APP_URL: z.string().url().default("http://localhost:3000"),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
  SHOPIFY_API_VERSION: z.string().default("2026-10"),
  BUSINESS_TIMEZONE: z.string().default("Asia/Kuala_Lumpur"),
  DATABASE_POOL_MAX: z.coerce.number().int().positive().default(10),
  LOG_LEVEL: z.enum(["debug", "info", "warn", "error"]).default("info"),
});

export type Env = z.infer<typeof schema>;

let cached: Env | null = null;

/** Validated environment. Throws with a readable message when configuration is missing. */
export function env(): Env {
  if (cached) return cached;
  const parsed = schema.safeParse(process.env);
  if (!parsed.success) {
    const issues = parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ");
    throw new Error(`Invalid environment configuration — ${issues}`);
  }
  cached = parsed.data;
  return cached;
}

export const isProduction = () => process.env.NODE_ENV === "production";
