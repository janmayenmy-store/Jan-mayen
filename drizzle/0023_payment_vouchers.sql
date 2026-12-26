CREATE TABLE "payment_vouchers" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voucher_no" text NOT NULL,
	"kind" text NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"payee" text NOT NULL,
	"supplier_id" uuid,
	"description" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"payment_method" text DEFAULT 'bank' NOT NULL,
	"bank_account_id" uuid,
	"planned_date" date,
	"paid_date" date,
	"bank_reference" text,
	"payee_bank_name" text,
	"payee_account_name" text,
	"payee_account_no" text,
	"journal_entry_id" uuid,
	"payload" jsonb,
	"source_type" text,
	"source_id" text,
	"recorded_directly" boolean DEFAULT false NOT NULL,
	"prepared_by" uuid,
	"submitted_at" timestamp with time zone,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"approval_note" text,
	"rejected_by" uuid,
	"rejected_at" timestamp with time zone,
	"rejection_reason" text,
	"paid_by" uuid,
	"paid_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancelled_at" timestamp with time zone,
	"cancel_reason" text,
	"voided_at" timestamp with time zone,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payment_vouchers_voucher_no_unique" UNIQUE("voucher_no"),
	CONSTRAINT "payment_vouchers_amount_ck" CHECK ("payment_vouchers"."amount" > 0),
	CONSTRAINT "payment_vouchers_kind_ck" CHECK ("kind" IN ('supplier', 'expense', 'salary', 'statutory', 'claim', 'withholding')),
	CONSTRAINT "payment_vouchers_status_ck" CHECK ("status" IN ('draft', 'submitted', 'approved', 'rejected', 'cancelled', 'paid', 'void')),
	CONSTRAINT "payment_vouchers_method_ck" CHECK ("payment_method" IN ('bank', 'cash', 'card'))
);
--> statement-breakpoint
CREATE TABLE "voucher_attachments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"voucher_id" uuid NOT NULL,
	"purpose" text NOT NULL,
	"filename" text NOT NULL,
	"content_type" text NOT NULL,
	"size_bytes" integer NOT NULL,
	"data" "bytea" NOT NULL,
	"uploaded_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "voucher_attachments_purpose_ck" CHECK ("purpose" IN ('support', 'proof')),
	CONSTRAINT "voucher_attachments_size_ck" CHECK ("size_bytes" > 0 AND "size_bytes" <= 10485760)
);
--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_prepared_by_users_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_rejected_by_users_id_fk" FOREIGN KEY ("rejected_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_paid_by_users_id_fk" FOREIGN KEY ("paid_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payment_vouchers" ADD CONSTRAINT "payment_vouchers_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_attachments" ADD CONSTRAINT "voucher_attachments_voucher_id_payment_vouchers_id_fk" FOREIGN KEY ("voucher_id") REFERENCES "public"."payment_vouchers"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "voucher_attachments" ADD CONSTRAINT "voucher_attachments_uploaded_by_users_id_fk" FOREIGN KEY ("uploaded_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "payment_vouchers_status_idx" ON "payment_vouchers" USING btree ("status");--> statement-breakpoint
CREATE INDEX "payment_vouchers_supplier_idx" ON "payment_vouchers" USING btree ("supplier_id");--> statement-breakpoint
CREATE INDEX "payment_vouchers_entry_idx" ON "payment_vouchers" USING btree ("journal_entry_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payment_vouchers_source_uq" ON "payment_vouchers" USING btree ("source_type","source_id");--> statement-breakpoint
CREATE INDEX "voucher_attachments_voucher_idx" ON "voucher_attachments" USING btree ("voucher_id");--> statement-breakpoint
-- Payments recorded before vouchers existed get a voucher each, marked as recorded directly. Nothing is re-posted.
CREATE TEMP TABLE pv_backfill ON COMMIT DROP AS
WITH je_amount AS (
  SELECT j.id, j.source_type, j.source_id, j.source_event, j.entry_date, j.description, j.created_by, j.created_at,
    (SELECT COALESCE(SUM(l.debit), 0) FROM journal_lines l WHERE l.journal_entry_id = j.id) AS amount,
    (SELECT b.id FROM journal_lines l JOIN bank_accounts b ON b.account_id = l.account_id WHERE l.journal_entry_id = j.id AND l.credit > 0 LIMIT 1) AS bank_id,
    EXISTS (SELECT 1 FROM journal_entries r WHERE r.reversal_of_id = j.id) AS reversed
  FROM journal_entries j
  WHERE j.reversal_of_id IS NULL AND j.status = 'posted'
)
SELECT 'supplier'::text AS kind, s.name AS payee, p.supplier_id, 'Supplier payment ' || p.payment_no || COALESCE(' — ' || p.note, '') AS description,
  p.amount_myr AS amount, 'bank'::text AS method, p.bank_account_id, p.payment_date AS paid_date, p.reference,
  (SELECT j.id FROM je_amount j WHERE j.source_type = 'supplier_payment' AND j.source_id = p.id::text ORDER BY j.created_at LIMIT 1) AS je_id,
  'supplier_payment'::text AS source_type, p.id::text AS source_id, p.created_by AS prepared_by, NULL::uuid AS approved_by, NULL::timestamptz AS approved_at,
  p.created_at, CASE WHEN p.status = 'void' THEN 'void' ELSE 'paid' END AS status, p.void_reason, p.voided_at,
  s.bank_name, s.bank_account_name, s.bank_account_no
FROM supplier_payments p JOIN suppliers s ON s.id = p.supplier_id
UNION ALL
SELECT 'expense', COALESCE(e.payee, c.name), e.supplier_id, e.expense_no || ' ' || e.description, e.total, e.payment_method, e.bank_account_id, e.expense_date, e.reference,
  (SELECT j.id FROM je_amount j WHERE j.source_type = 'expense' AND j.source_id = e.id::text ORDER BY j.created_at LIMIT 1),
  'expense', e.id::text, e.created_by, NULL, NULL, e.created_at, CASE WHEN e.status = 'void' THEN 'void' ELSE 'paid' END, NULL, NULL, NULL, NULL, NULL
FROM expenses e JOIN expense_categories c ON c.id = e.category_id
WHERE e.payment_method IN ('bank', 'cash', 'card') AND e.total > 0
UNION ALL
SELECT 'salary', 'Staff salaries (' || r.employee_count || ' employee' || CASE WHEN r.employee_count = 1 THEN '' ELSE 's' END || ')', NULL, j.description, j.amount, 'bank', COALESCE(j.bank_id, r.paid_bank_account_id), j.entry_date, NULL,
  j.id, 'payroll_salary', j.id::text, j.created_by, r.approved_by, r.approved_at, j.created_at, CASE WHEN j.reversed THEN 'void' ELSE 'paid' END, NULL, NULL, NULL, NULL, NULL
FROM je_amount j JOIN payroll_runs r ON r.id::text = j.source_id
WHERE j.source_type = 'payroll_run' AND j.source_event = 'payment' AND j.amount > 0
UNION ALL
SELECT 'statutory',
  CASE split_part(j.source_event, ':', 2) WHEN 'epf' THEN 'EPF (KWSP)' WHEN 'socso' THEN 'SOCSO & LINDUNG (PERKESO)' WHEN 'eis' THEN 'EIS (PERKESO)' WHEN 'pcb' THEN 'PCB / MTD and CP38 (LHDN)' WHEN 'zakat' THEN 'Zakat' WHEN 'hrd' THEN 'HRD Corp levy' ELSE 'Statutory body' END,
  NULL, j.description, j.amount, 'bank', j.bank_id, j.entry_date, r.remittances -> split_part(j.source_event, ':', 2) ->> 'reference',
  j.id, 'payroll_remittance', j.id::text, j.created_by, r.approved_by, r.approved_at, j.created_at, CASE WHEN j.reversed THEN 'void' ELSE 'paid' END, NULL, NULL, NULL, NULL, NULL
FROM je_amount j JOIN payroll_runs r ON r.id::text = j.source_id
WHERE j.source_type = 'payroll_run' AND j.source_event LIKE 'remit:%' AND j.amount > 0
UNION ALL
SELECT 'claim', emp.full_name || ' (' || emp.employee_no || ')', NULL, cl.claim_no || ' reimbursement: ' || cl.description, j.amount, 'bank', j.bank_id, j.entry_date, NULL,
  j.id, 'claim_payment', j.id::text, j.created_by, cl.decided_by, cl.decided_at, j.created_at, CASE WHEN j.reversed THEN 'void' ELSE 'paid' END, NULL, NULL, NULL, NULL, NULL
FROM je_amount j JOIN expense_claims cl ON cl.id::text = j.source_id JOIN employees emp ON emp.id = cl.employee_id
WHERE j.source_type = 'expense_claim' AND j.source_event LIKE 'payment%' AND j.amount > 0
UNION ALL
SELECT 'withholding', 'LHDN (withholding tax)', NULL, 'Withholding tax ' || w.form || ' (' || w.remittance_no || ')', w.amount_myr, 'bank', w.bank_account_id, w.payment_date, w.reference,
  (SELECT j.id FROM je_amount j WHERE j.source_type = 'withholding_remittance' AND j.source_id = w.id::text ORDER BY j.created_at LIMIT 1),
  'withholding_remittance', w.id::text, w.created_by, NULL, NULL, w.created_at, CASE WHEN w.status = 'void' THEN 'void' ELSE 'paid' END, w.void_reason, w.voided_at, NULL, NULL, NULL
FROM withholding_remittances w;
--> statement-breakpoint
INSERT INTO payment_vouchers (voucher_no, kind, status, payee, supplier_id, description, amount, payment_method, bank_account_id, planned_date, paid_date, bank_reference,
  payee_bank_name, payee_account_name, payee_account_no, journal_entry_id, source_type, source_id, recorded_directly, prepared_by, approved_by, approved_at, paid_by, paid_at,
  voided_at, void_reason, created_at, updated_at)
SELECT 'PV-' || extract(year FROM now())::int || '-' || lpad((row_number() OVER (ORDER BY b.paid_date, b.created_at, b.source_id))::text, 5, '0'),
  b.kind, b.status, b.payee, b.supplier_id, b.description, b.amount, b.method, b.bank_account_id, b.paid_date, b.paid_date, b.reference,
  b.bank_name, b.bank_account_name, b.bank_account_no, b.je_id, b.source_type, b.source_id, true, b.prepared_by, b.approved_by, b.approved_at, b.prepared_by, b.created_at,
  CASE WHEN b.status = 'void' THEN COALESCE(b.voided_at, now()) END, CASE WHEN b.status = 'void' THEN COALESCE(b.void_reason, 'Voided before payment vouchers existed') END,
  b.created_at, now()
FROM pv_backfill b
WHERE b.amount > 0;
--> statement-breakpoint
INSERT INTO document_sequences (prefix, next_value)
SELECT 'PV-' || extract(year FROM now())::int, COUNT(*) + 1 FROM payment_vouchers
ON CONFLICT (prefix) DO UPDATE SET next_value = GREATEST(document_sequences.next_value, EXCLUDED.next_value);
