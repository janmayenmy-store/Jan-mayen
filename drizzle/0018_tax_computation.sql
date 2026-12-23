CREATE TABLE "account_tax_treatments" (
	"account_id" uuid PRIMARY KEY NOT NULL,
	"treatment" text NOT NULL,
	"deductible_pct" numeric(5, 2),
	"note" text,
	"updated_by" uuid,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "account_tax_treatments_pct_ck" CHECK (("account_tax_treatments"."treatment" = 'partly_deductible') = ("account_tax_treatments"."deductible_pct" IS NOT NULL) AND ("account_tax_treatments"."deductible_pct" IS NULL OR ("account_tax_treatments"."deductible_pct" > 0 AND "account_tax_treatments"."deductible_pct" < 100)))
);
--> statement-breakpoint
CREATE TABLE "tax_computations" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"year_end" date NOT NULL,
	"year_of_assessment" integer NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"inputs" jsonb DEFAULT '{"adjustments":[]}'::jsonb NOT NULL,
	"result" jsonb,
	"chargeable_income" numeric(14, 2),
	"tax" numeric(14, 2),
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	"finalised_by" uuid,
	"finalised_at" timestamp with time zone,
	"reopened_by" uuid,
	"reopened_at" timestamp with time zone,
	"reopen_reason" text
);
--> statement-breakpoint
CREATE TABLE "tax_rate_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"year_of_assessment" integer NOT NULL,
	"bands" jsonb NOT NULL,
	"small_value_max" numeric(14, 2),
	"small_value_cap" numeric(14, 2),
	"source" text NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "tax_rate_sets_year_of_assessment_unique" UNIQUE("year_of_assessment")
);
--> statement-breakpoint
ALTER TABLE "asset_categories" ADD COLUMN "ca_initial_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "asset_categories" ADD COLUMN "ca_annual_pct" numeric(5, 2);--> statement-breakpoint
ALTER TABLE "asset_categories" ADD COLUMN "ca_qe_cap" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD COLUMN "tax_residual_bf" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD COLUMN "tax_small_value" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "account_tax_treatments" ADD CONSTRAINT "account_tax_treatments_account_id_accounts_id_fk" FOREIGN KEY ("account_id") REFERENCES "public"."accounts"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "account_tax_treatments" ADD CONSTRAINT "account_tax_treatments_updated_by_users_id_fk" FOREIGN KEY ("updated_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_computations" ADD CONSTRAINT "tax_computations_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_computations" ADD CONSTRAINT "tax_computations_finalised_by_users_id_fk" FOREIGN KEY ("finalised_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_computations" ADD CONSTRAINT "tax_computations_reopened_by_users_id_fk" FOREIGN KEY ("reopened_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "tax_rate_sets" ADD CONSTRAINT "tax_rate_sets_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "tax_computations_current_uq" ON "tax_computations" USING btree ("year_end") WHERE "tax_computations"."status" <> 'reopened';--> statement-breakpoint
-- A final tax computation is a record: it cannot be deleted or changed, only marked as reopened (once).
-- Drafts change freely.
CREATE OR REPLACE FUNCTION jm_guard_tax_computation() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'draft' THEN RETURN OLD; END IF;
    RAISE EXCEPTION 'A final tax computation cannot be deleted; reopen it instead' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'reopened' THEN
    RAISE EXCEPTION 'This tax computation was reopened and cannot change' USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status = 'final' THEN
    IF NEW.status <> 'reopened' OR NEW.reopened_at IS NULL OR NEW.reopened_by IS NULL OR COALESCE(length(trim(NEW.reopen_reason)), 0) = 0
       OR (NEW.id, NEW.year_end, NEW.year_of_assessment, NEW.inputs, NEW.result, NEW.chargeable_income, NEW.tax, NEW.created_by, NEW.created_at, NEW.finalised_by, NEW.finalised_at)
          IS DISTINCT FROM (OLD.id, OLD.year_end, OLD.year_of_assessment, OLD.inputs, OLD.result, OLD.chargeable_income, OLD.tax, OLD.created_by, OLD.created_at, OLD.finalised_by, OLD.finalised_at) THEN
      RAISE EXCEPTION 'A final tax computation can only be marked as reopened' USING ERRCODE = 'check_violation';
    END IF;
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'reopened' THEN
    RAISE EXCEPTION 'Only a final tax computation can be reopened' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER tax_computations_guard BEFORE UPDATE OR DELETE ON tax_computations FOR EACH ROW EXECUTE FUNCTION jm_guard_tax_computation();
