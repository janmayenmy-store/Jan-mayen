/**
 * Staff claims that are in the ledger, shaped like rows of the expenses table, so the Expenses page, its export and
 * the totals by category show every cost posted through an expense category.
 *
 * A claim reaches the ledger in one of two ways:
 *   - paid directly from a bank account: its payment entry (Dr the category's account, Cr the bank), dated the
 *     payment date. Reversing the payment reopens the claim, so a reversed payment is not listed;
 *   - reimbursed in a payroll run: the run's accrual entry, dated the last day of the run's month, once the run is
 *     approved (and while it is not void).
 * Submitted, approved-but-unpaid, rejected and cancelled claims are not in the ledger and are not listed.
 */
import { sql } from "drizzle-orm";

/** Columns: id, kind, expense_no, expense_date, category_id, payee, description, amount, tax_amount, total,
 *  payment_method, bank, reference, status, journal_id, user_name. Same as the expense half of the union. */
export const POSTED_CLAIM_ROWS = sql`
  SELECT x.id, 'claim'::text AS kind, x.claim_no AS expense_no,
         COALESCE(pe.entry_date, (make_date(pr.period_year, pr.period_month, 1) + interval '1 month' - interval '1 day')::date) AS expense_date,
         x.category_id, emp.full_name AS payee, x.description, x.amount, 0::numeric AS tax_amount, x.amount AS total,
         CASE WHEN pr.id IS NOT NULL THEN 'claim_payroll' ELSE 'claim_direct' END AS payment_method,
         CASE WHEN pr.id IS NOT NULL THEN pr.run_no
              ELSE (SELECT b.name FROM journal_lines jl JOIN bank_accounts b ON b.account_id = jl.account_id WHERE jl.journal_entry_id = pe.id AND jl.credit > 0 LIMIT 1) END AS bank,
         x.receipt_ref AS reference, 'posted'::text AS status, COALESCE(pe.id, pr.journal_entry_id) AS journal_id, u.name AS user_name
  FROM expense_claims x
  JOIN employees emp ON emp.id = x.employee_id
  LEFT JOIN users u ON u.id = x.created_by
  LEFT JOIN LATERAL (
    SELECT je.id, je.entry_date FROM journal_entries je
    WHERE x.status = 'paid' AND x.paid_via = 'direct'
      AND je.source_type = 'expense_claim' AND je.source_id = x.id::text AND je.source_event LIKE 'payment%' AND je.status = 'posted'
      AND NOT EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_id = je.id)
    ORDER BY je.created_at DESC LIMIT 1
  ) pe ON TRUE
  LEFT JOIN payroll_runs pr ON pr.id = x.payroll_run_id AND pr.status IN ('approved', 'paid')
  WHERE pe.id IS NOT NULL OR pr.id IS NOT NULL
`;

/** How each row was paid, for the screen and exports. */
export const PAID_BY: Record<string, string> = {
  bank: "Bank transfer",
  card: "Card",
  cash: "Cash",
  unpaid: "Not yet paid",
  claim_direct: "Staff claim, paid directly",
  claim_payroll: "Staff claim, through payroll",
};
