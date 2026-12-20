import { sql } from "drizzle-orm";
import { db } from "@/lib/db";

/** Read models for the exchange-rate page. */

export async function rateHistory(f: { currency?: string; limit?: number } = {}) {
  return (
    await db().execute<{ id: string; currency: string; rate_date: string; rate: string; source: string; note: string | null; by: string | null; updated_at: string }>(sql`
      SELECT r.id, r.currency, r.rate_date::text, r.rate::text, r.source, r.note, u.name AS by, r.updated_at::text
      FROM exchange_rates r LEFT JOIN users u ON u.id = r.created_by
      WHERE ${f.currency ? sql`r.currency = ${f.currency}` : sql`true`}
      ORDER BY r.rate_date DESC, r.currency LIMIT ${f.limit ?? 200}`)
  ).rows;
}

/** Currencies in use on open purchasing documents and suppliers, so missing rates can be pointed out. */
export async function currenciesInUse() {
  return (
    await db().execute<{ currency: string; open_documents: number }>(sql`
      SELECT currency, SUM(n)::int AS open_documents FROM (
        SELECT currency, COUNT(*) AS n FROM supplier_invoices WHERE currency <> 'MYR' AND status IN ('posted', 'partially_paid') GROUP BY currency
        UNION ALL SELECT currency, COUNT(*) FROM supplier_credit_notes WHERE currency <> 'MYR' AND status IN ('posted', 'partially_applied') GROUP BY currency
        UNION ALL SELECT currency, 0 FROM suppliers WHERE currency <> 'MYR' AND is_active GROUP BY currency
      ) x GROUP BY currency ORDER BY currency`)
  ).rows;
}

export async function revaluationRuns() {
  return (
    await db().execute<{
      id: string;
      run_no: string;
      period_end: string;
      reversal_date: string;
      status: "posted" | "cancelled";
      net_myr: string;
      cancel_reason: string | null;
      by: string | null;
      documents: number;
      main_id: string | null;
      main_no: string | null;
      reverse_id: string | null;
      reverse_no: string | null;
    }>(sql`
      SELECT r.id, r.run_no, r.period_end::text, r.reversal_date::text, r.status, r.net_myr::text, r.cancel_reason, u.name AS by,
             (SELECT COUNT(*) FROM fx_revaluation_lines l WHERE l.revaluation_id = r.id)::int AS documents,
             m.id AS main_id, m.entry_no AS main_no, v.id AS reverse_id, v.entry_no AS reverse_no
      FROM fx_revaluations r LEFT JOIN users u ON u.id = r.created_by
      LEFT JOIN journal_entries m ON m.source_type = 'fx_revaluation' AND m.source_id = r.id::text AND m.source_event = 'main'
      LEFT JOIN journal_entries v ON v.source_type = 'fx_revaluation' AND v.source_id = r.id::text AND v.source_event = 'reverse'
      ORDER BY r.period_end DESC, r.created_at DESC LIMIT 60`)
  ).rows;
}
