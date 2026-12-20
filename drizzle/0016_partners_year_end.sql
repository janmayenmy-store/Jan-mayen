CREATE TABLE "financial_year_closes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"year_start" date NOT NULL,
	"year_end" date NOT NULL,
	"profit" numeric(14, 2) NOT NULL,
	"allocations" jsonb NOT NULL,
	"journal_entry_id" uuid,
	"previous_lock_date" text DEFAULT '' NOT NULL,
	"closed_by" uuid,
	"closed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reopened_by" uuid,
	"reopened_at" timestamp with time zone,
	"reopen_reason" text,
	"reversal_entry_id" uuid,
	CONSTRAINT "financial_year_closes_reopen_check" CHECK (("financial_year_closes"."reopened_at" IS NULL) = ("financial_year_closes"."reopened_by" IS NULL AND "financial_year_closes"."reopen_reason" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "partners" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"profit_share_bps" integer NOT NULL,
	"capital_account_id" uuid NOT NULL,
	"current_account_id" uuid NOT NULL,
	"joined_on" date,
	"left_on" date,
	"is_active" boolean DEFAULT true NOT NULL,
	"note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "partners_share_check" CHECK ("partners"."profit_share_bps" BETWEEN 0 AND 10000)
);
--> statement-breakpoint
ALTER TABLE "financial_year_closes" ADD CONSTRAINT "financial_year_closes_journal_entry_id_journal_entries_id_fk" FOREIGN KEY ("journal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_year_closes" ADD CONSTRAINT "financial_year_closes_closed_by_users_id_fk" FOREIGN KEY ("closed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_year_closes" ADD CONSTRAINT "financial_year_closes_reopened_by_users_id_fk" FOREIGN KEY ("reopened_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "financial_year_closes" ADD CONSTRAINT "financial_year_closes_reversal_entry_id_journal_entries_id_fk" FOREIGN KEY ("reversal_entry_id") REFERENCES "public"."journal_entries"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_capital_account_id_accounts_id_fk" FOREIGN KEY ("capital_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_current_account_id_accounts_id_fk" FOREIGN KEY ("current_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "partners" ADD CONSTRAINT "partners_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "financial_year_closes_open_uq" ON "financial_year_closes" USING btree ("year_end") WHERE "financial_year_closes"."reopened_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "partners_capital_account_uq" ON "partners" USING btree ("capital_account_id");--> statement-breakpoint
CREATE UNIQUE INDEX "partners_current_account_uq" ON "partners" USING btree ("current_account_id");--> statement-breakpoint
-- A year-end close is a record of what was allocated and locked. It is never deleted, and the only change allowed
-- is recording that the year was reopened (once), by whom, why, and the entry that reversed the allocation.
CREATE OR REPLACE FUNCTION jm_guard_year_close() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'A year-end close cannot be deleted; reopen the year instead' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.reopened_at IS NOT NULL THEN
    RAISE EXCEPTION 'This year-end close was already reopened and cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF (NEW.id, NEW.year_start, NEW.year_end, NEW.profit, NEW.allocations, NEW.journal_entry_id, NEW.previous_lock_date, NEW.closed_by, NEW.closed_at)
     IS DISTINCT FROM (OLD.id, OLD.year_start, OLD.year_end, OLD.profit, OLD.allocations, OLD.journal_entry_id, OLD.previous_lock_date, OLD.closed_by, OLD.closed_at) THEN
    RAISE EXCEPTION 'A year-end close can only be marked as reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER financial_year_closes_guard BEFORE UPDATE OR DELETE ON financial_year_closes FOR EACH ROW EXECUTE FUNCTION jm_guard_year_close();
