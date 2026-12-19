import { and, gt, isNull, sql } from "drizzle-orm";
import { route } from "@/lib/api";
import { db, schema } from "@/lib/db";
import { credentialMetadata } from "@/lib/integrations/credentials";

export const GET = route({ permission: "dashboard.view" }, async () => {
  const creds = await credentialMetadata();
  const states = await db().select().from(schema.syncState);
  const since = new Date(Date.now() - 7 * 86400_000);
  const errors = await db()
    .select({ provider: schema.syncErrors.provider, n: sql<number>`count(*)::int` })
    .from(schema.syncErrors)
    .where(and(isNull(schema.syncErrors.resolvedAt), gt(schema.syncErrors.createdAt, since)))
    .groupBy(schema.syncErrors.provider);
  const summary = (provider: "shopify" | "buffer") => {
    const own = states.filter((s) => s.provider === provider && s.lastSuccessAt);
    const last = own.length ? new Date(Math.min(...own.map((s) => s.lastSuccessAt!.getTime()))).toISOString() : null;
    return { configured: !!creds[provider], lastSuccessAt: last, openErrors: errors.find((e) => e.provider === provider)?.n ?? 0 };
  };
  return { shopify: summary("shopify"), buffer: summary("buffer") };
});

