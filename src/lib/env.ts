import { z } from "zod";

const schema = z.object({
  NODE_ENV: z.enum(["development", "test", "production"]).default("development"),
  DATABASE_URL: z.string().min(1, "DATABASE_URL is required"),
  /** Owner login used by `npm run db:migrate` (falls back to DATABASE_URL). See docs/operations/database-roles.md. */
  MIGRATION_DATABASE_URL: z.string().optional(),
  /** Name of the restricted login in DATABASE_URL; db:migrate grants it data privileges only. */
  DATABASE_APP_ROLE: z.string().optional(),
  /** 32 random bytes, base64. Encrypts integration credentials at rest. Generate: openssl rand -base64 32 */
  APP_ENCRYPTION_KEY: z.string().min(40, "APP_ENCRYPTION_KEY must be 32 bytes base64 (openssl rand -base64 32)"),
  /** Public base URL of the ERP, used for webhook callback URLs and links in emails. */
  APP_URL: z.string().url().default("http://localhost:3000"),
  SESSION_TTL_HOURS: z.coerce.number().int().positive().default(12),
  /** Reverse proxies in front of the app that append to X-Forwarded-For (1 for the bundled Caddy). See docs/operations/security.md. */
  TRUSTED_PROXY_HOPS: z.coerce.number().int().min(0).max(5).default(1),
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
