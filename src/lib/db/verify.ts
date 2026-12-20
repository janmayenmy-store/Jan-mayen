/**
 * Checks that a database (usually a freshly restored backup) holds complete, balanced books:
 *
 *   1. every journal entry balances and has at least two lines;
 *   2. total debits equal total credits (the trial balance balances);
 *   3. receivables, payables, inventory and fixed assets reconcile to their subledgers;
 *   4. with --manifest FILE: every table has at least the rows counted when the backup was taken.
 *
 *   node dist/scripts/verify.mjs [--manifest backup.manifest.json] [--json]
 *
 * Exits 0 when every check passes, 1 otherwise. Reads only; safe to run against production.
 */
import { readFileSync } from "node:fs";
import { sql } from "drizzle-orm";
import { closeDb, db } from "./index";
import { reconcileAll } from "@/lib/services/reconciliation";

type Check = { name: string; ok: boolean; detail: string };

export async function verifyDatabase(manifest?: { tables: Record<string, number> }) {
  const checks: Check[] = [];
  const one = async <T>(q: ReturnType<typeof sql>) => (await db().execute(q)).rows[0] as T;

  const unbalanced = await one<{ n: number }>(sql`
    SELECT COUNT(*)::int AS n FROM (
      SELECT e.id FROM journal_entries e LEFT JOIN journal_lines l ON l.journal_entry_id = e.id
      GROUP BY e.id HAVING COALESCE(SUM(l.debit), 0) <> COALESCE(SUM(l.credit), 0) OR COUNT(l.id) < 2
    ) x`);
  checks.push({ name: "Every journal entry balances", ok: unbalanced.n === 0, detail: unbalanced.n ? `${unbalanced.n} entries do not balance or have fewer than two lines` : "all entries balance" });

  const tb = await one<{ entries: number; dr: string; cr: string }>(sql`
    SELECT (SELECT COUNT(*)::int FROM journal_entries) AS entries, COALESCE(SUM(debit), 0) AS dr, COALESCE(SUM(credit), 0) AS cr FROM journal_lines`);
  checks.push({ name: "Trial balance balances", ok: tb.dr === tb.cr, detail: `${tb.entries} entries; debits RM ${tb.dr}, credits RM ${tb.cr}` });

  const rec = await reconcileAll();
  for (const r of [rec.receivables, rec.payables, rec.inventory, rec.assetCost, rec.assetDepreciation]) {
    checks.push({
      name: `${r.code} ${r.name} reconciles`,
      ok: r.status !== "difference",
      detail: `ledger RM ${(r.glSen / 100).toFixed(2)}, subledger RM ${(r.subledgerSen / 100).toFixed(2)}, difference RM ${(r.differenceSen / 100).toFixed(2)} (${r.status})`,
    });
  }

  if (manifest) {
    const short: string[] = [];
    for (const [table, expected] of Object.entries(manifest.tables)) {
      if (!/^[a-z_][a-z0-9_]*$/.test(table)) continue;
      const got = await one<{ n: number }>(sql.raw(`SELECT COUNT(*)::int AS n FROM public."${table}"`)).catch(() => ({ n: -1 }));
      // Counts are taken just before the dump starts, so the backup can only hold the same or more rows.
      if (got.n < expected) short.push(`${table}: ${got.n < 0 ? "missing" : got.n} < ${expected}`);
    }
    checks.push({ name: "Row counts match the backup manifest", ok: short.length === 0, detail: short.length ? short.join("; ") : `${Object.keys(manifest.tables).length} tables complete` });
  }
  return { ok: checks.every((c) => c.ok), checks };
}

const isMain = process.argv[1] && /(^|[\\/])verify\.(ts|mjs|js)$/.test(process.argv[1]);
if (isMain) {
  const args = process.argv.slice(2);
  const mi = args.indexOf("--manifest");
  const manifest = mi >= 0 ? JSON.parse(readFileSync(args[mi + 1], "utf8")) : undefined;
  verifyDatabase(manifest)
    .then(async (res) => {
      if (args.includes("--json")) console.log(JSON.stringify(res, null, 2));
      else for (const c of res.checks) console.log(`${c.ok ? "PASS" : "FAIL"}  ${c.name}: ${c.detail}`);
      await closeDb();
      process.exit(res.ok ? 0 : 1);
    })
    .catch(async (err) => {
      console.error("[verify] failed:", err);
      await closeDb().catch(() => {});
      process.exit(1);
    });
}
