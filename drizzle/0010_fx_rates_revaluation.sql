CREATE TABLE "exchange_rates" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"currency" text NOT NULL,
	"rate_date" date NOT NULL,
	"rate" numeric(14, 6) NOT NULL,
	"source" text DEFAULT 'manual' NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fx_revaluation_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"revaluation_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"supplier_id" uuid NOT NULL,
	"supplier_invoice_id" uuid,
	"credit_note_id" uuid,
	"document_no" text NOT NULL,
	"currency" text NOT NULL,
	"booked_rate" numeric(14, 6) NOT NULL,
	"closing_rate" numeric(14, 6) NOT NULL,
	"rate_date" date NOT NULL,
	"open_foreign" numeric(14, 2) NOT NULL,
	"booked_myr" numeric(14, 2) NOT NULL,
	"revalued_myr" numeric(14, 2) NOT NULL,
	"payable_change_myr" numeric(14, 2) NOT NULL
);
--> statement-breakpoint
CREATE TABLE "fx_revaluations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_no" text NOT NULL,
	"period_end" date NOT NULL,
	"reversal_date" date NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"net_myr" numeric(14, 2) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"cancelled_at" timestamp with time zone,
	"cancelled_by" uuid,
	"cancel_reason" text,
	CONSTRAINT "fx_revaluations_run_no_unique" UNIQUE("run_no")
);
--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluation_lines" ADD CONSTRAINT "fx_revaluation_lines_revaluation_id_fx_revaluations_id_fk" FOREIGN KEY ("revaluation_id") REFERENCES "public"."fx_revaluations"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluation_lines" ADD CONSTRAINT "fx_revaluation_lines_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluation_lines" ADD CONSTRAINT "fx_revaluation_lines_supplier_invoice_id_supplier_invoices_id_fk" FOREIGN KEY ("supplier_invoice_id") REFERENCES "public"."supplier_invoices"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluation_lines" ADD CONSTRAINT "fx_revaluation_lines_credit_note_id_supplier_credit_notes_id_fk" FOREIGN KEY ("credit_note_id") REFERENCES "public"."supplier_credit_notes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_cancelled_by_users_id_fk" FOREIGN KEY ("cancelled_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "exchange_rates_uq" ON "exchange_rates" USING btree ("currency","rate_date");--> statement-breakpoint
CREATE INDEX "fx_revaluation_lines_run_idx" ON "fx_revaluation_lines" USING btree ("revaluation_id");--> statement-breakpoint
CREATE UNIQUE INDEX "fx_revaluations_period_uq" ON "fx_revaluations" USING btree ("period_end") WHERE "fx_revaluations"."status" = 'posted';--> statement-breakpoint
ALTER TABLE "exchange_rates" ADD CONSTRAINT "exchange_rates_rate_chk" CHECK ("rate" > 0 AND "currency" ~ '^[A-Z]{3}$' AND "currency" <> 'MYR');--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_dates_chk" CHECK ("reversal_date" > "period_end");--> statement-breakpoint
ALTER TABLE "fx_revaluations" ADD CONSTRAINT "fx_revaluations_cancel_chk" CHECK (("status" = 'cancelled') = ("cancelled_at" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "fx_revaluation_lines" ADD CONSTRAINT "fx_revaluation_lines_doc_chk" CHECK (("kind" = 'invoice' AND "supplier_invoice_id" IS NOT NULL AND "credit_note_id" IS NULL) OR ("kind" = 'credit_note' AND "credit_note_id" IS NOT NULL AND "supplier_invoice_id" IS NULL));--> statement-breakpoint
INSERT INTO "accounts" ("code", "name", "type", "subtype", "cash_flow_category", "description", "is_system")
VALUES ('4930', 'Unrealised Foreign Exchange Gain / (Loss)', 'income', 'other_income', 'operating',
        'Period-end revaluation of open foreign-currency payables at the closing rate; reversed on the first day of the next period.', true)
ON CONFLICT ("code") DO NOTHING;
