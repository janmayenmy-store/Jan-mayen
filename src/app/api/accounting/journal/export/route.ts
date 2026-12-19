import { z } from "zod";
import { route, tableResponse, zFormat } from "@/lib/api";
import { formatPeriod, parsePeriod } from "@/lib/dates";
import { listJournal, SOURCE_LABEL } from "@/lib/services/accounting-queries";

const query = z.object({
  period: z.string().optional(),
  from: z.string().optional(),
  to: z.string().optional(),
  source: z.string().max(40).optional(),
  account: z.string().max(10).optional(),
  q: z.string().max(100).optional(),
  format: zFormat.default("csv"),
});

/** Journal lines for the period: one row per line, so the file can be re-totalled by account. */
export const GET = route({ permission: "accounting.view", query }, async ({ query }) => {
  const p = parsePeriod(query, "mtd");
  const { db } = await import("@/lib/db");
  const { sql } = await import("drizzle-orm");
  const entries = await listJournal({ ...query, from: p.start, to: p.end, page: 1, pageSize: 100_000 });
  const ids = entries.rows.map((r) => r.id);
  const lines = ids.length
    ? ((
        await db().execute(sql`
          SELECT jl.journal_entry_id AS id, a.code, a.name, jl.debit, jl.credit, jl.description
          FROM journal_lines jl JOIN accounts a ON a.id = jl.account_id
          WHERE jl.journal_entry_id IN (${sql.join(ids.map((i) => sql`${i}::uuid`), sql`, `)})
          ORDER BY (jl.debit > 0) DESC, a.code
        `)
      ).rows as { id: string; code: string; name: string; debit: string; credit: string; description: string | null }[])
    : [];
  const byEntry = new Map(entries.rows.map((e) => [e.id, e]));
  const rows = lines
    .map((l) => {
      const e = byEntry.get(l.id)!;
      return { entryNo: e.entryNo, date: e.date, source: SOURCE_LABEL[e.sourceType] ?? e.sourceType, description: e.description, account: `${l.code} ${l.name}`, debit: Number(l.debit), credit: Number(l.credit), memo: l.description ?? "" };
    })
    .sort((a, b) => (a.date === b.date ? a.entryNo.localeCompare(b.entryNo) : a.date.localeCompare(b.date)));
  return tableResponse(
    {
      name: "Journal",
      columns: [
        { key: "entryNo", label: "Entry", width: 14 },
        { key: "date", label: "Date", format: "date" },
        { key: "source", label: "Source", width: 16 },
        { key: "description", label: "Description", width: 36 },
        { key: "account", label: "Account", width: 30 },
        { key: "debit", label: "Debit (RM)", format: "money" },
        { key: "credit", label: "Credit (RM)", format: "money" },
        { key: "memo", label: "Line memo", width: 24 },
      ],
      rows,
    },
    query.format,
    { title: "Journal", fileBase: "journal", meta: [{ label: "Period", value: formatPeriod(p) }], notes: ["Management ledger. Reversals appear as separate entries; nothing is edited after posting."] },
  );
});
