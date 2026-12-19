import { drizzle, type NodePgDatabase } from "drizzle-orm/node-postgres";
import pg from "pg";
import { env } from "@/lib/env";
import * as schema from "./schema";

// numeric → string (exact), int8/bigserial → number, date → 'YYYY-MM-DD' string.
pg.types.setTypeParser(20, (v) => Number(v));
pg.types.setTypeParser(1082, (v) => v);

export type Database = NodePgDatabase<typeof schema>;
export type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
export type DbOrTx = Database | Tx;

const globalForDb = globalThis as unknown as { __jmPool?: pg.Pool; __jmDb?: Database };

export function pool(): pg.Pool {
  if (!globalForDb.__jmPool) {
    const e = env();
    globalForDb.__jmPool = new pg.Pool({
      connectionString: e.DATABASE_URL,
      max: e.DATABASE_POOL_MAX,
      idleTimeoutMillis: 30_000,
      application_name: "janmayen-erp",
    });
    globalForDb.__jmPool.on("error", (err) => console.error("[db] idle client error", err));
  }
  return globalForDb.__jmPool;
}

export function db(): Database {
  if (!globalForDb.__jmDb) globalForDb.__jmDb = drizzle(pool(), { schema, casing: "snake_case" });
  return globalForDb.__jmDb;
}

export async function closeDb() {
  if (globalForDb.__jmPool) {
    await globalForDb.__jmPool.end();
    globalForDb.__jmPool = undefined;
    globalForDb.__jmDb = undefined;
  }
}

export { schema };
