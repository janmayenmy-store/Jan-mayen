CREATE TABLE "asset_categories" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"cost_account_id" uuid NOT NULL,
	"accumulated_account_id" uuid NOT NULL,
	"expense_account_id" uuid NOT NULL,
	"default_life_months" integer NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "asset_categories_name_unique" UNIQUE("name")
);
--> statement-breakpoint
CREATE TABLE "depreciation_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid,
	"asset_id" uuid NOT NULL,
	"through_period" date NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "depreciation_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"period" date NOT NULL,
	"status" text DEFAULT 'posted' NOT NULL,
	"total" numeric(14, 2) NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"reversed_at" timestamp with time zone
);
--> statement-breakpoint
CREATE TABLE "fixed_assets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"asset_no" text NOT NULL,
	"name" text NOT NULL,
	"description" text,
	"category_id" uuid NOT NULL,
	"serial_no" text,
	"location" text,
	"supplier_id" uuid,
	"acquisition_date" date NOT NULL,
	"depreciation_start" date NOT NULL,
	"cost" numeric(14, 2) NOT NULL,
	"residual_value" numeric(14, 2) DEFAULT '0' NOT NULL,
	"useful_life_months" integer NOT NULL,
	"opening_accumulated" numeric(14, 2) DEFAULT '0' NOT NULL,
	"opening_through" date,
	"funding" text NOT NULL,
	"bank_account_id" uuid,
	"supplier_invoice_line_id" uuid,
	"status" text DEFAULT 'active' NOT NULL,
	"disposal_date" date,
	"disposal_proceeds" numeric(14, 2),
	"disposal_note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "fixed_assets_asset_no_unique" UNIQUE("asset_no"),
	CONSTRAINT "fixed_assets_cost_ck" CHECK ("fixed_assets"."cost" > 0 AND "fixed_assets"."residual_value" >= 0 AND "fixed_assets"."residual_value" < "fixed_assets"."cost" AND "fixed_assets"."useful_life_months" > 0)
);
--> statement-breakpoint
ALTER TABLE "asset_categories" ADD CONSTRAINT "asset_categories_cost_account_id_accounts_id_fk" FOREIGN KEY ("cost_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_categories" ADD CONSTRAINT "asset_categories_accumulated_account_id_accounts_id_fk" FOREIGN KEY ("accumulated_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "asset_categories" ADD CONSTRAINT "asset_categories_expense_account_id_accounts_id_fk" FOREIGN KEY ("expense_account_id") REFERENCES "public"."accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_lines" ADD CONSTRAINT "depreciation_lines_run_id_depreciation_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."depreciation_runs"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_lines" ADD CONSTRAINT "depreciation_lines_asset_id_fixed_assets_id_fk" FOREIGN KEY ("asset_id") REFERENCES "public"."fixed_assets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "depreciation_runs" ADD CONSTRAINT "depreciation_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_category_id_asset_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."asset_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_supplier_id_suppliers_id_fk" FOREIGN KEY ("supplier_id") REFERENCES "public"."suppliers"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_supplier_invoice_line_id_supplier_invoice_lines_id_fk" FOREIGN KEY ("supplier_invoice_line_id") REFERENCES "public"."supplier_invoice_lines"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "fixed_assets" ADD CONSTRAINT "fixed_assets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "depreciation_lines_asset_idx" ON "depreciation_lines" USING btree ("asset_id");--> statement-breakpoint
CREATE INDEX "depreciation_lines_run_idx" ON "depreciation_lines" USING btree ("run_id");--> statement-breakpoint
CREATE UNIQUE INDEX "depreciation_runs_period_uq" ON "depreciation_runs" USING btree ("period") WHERE "depreciation_runs"."status" = 'posted';--> statement-breakpoint
CREATE UNIQUE INDEX "fixed_assets_si_line_uq" ON "fixed_assets" USING btree ("supplier_invoice_line_id") WHERE "fixed_assets"."status" <> 'cancelled';--> statement-breakpoint
CREATE INDEX "fixed_assets_category_idx" ON "fixed_assets" USING btree ("category_id");--> statement-breakpoint
INSERT INTO "accounts" ("code", "name", "type", "subtype", "cash_flow_category", "description", "is_system")
VALUES ('4920', 'Gain / (Loss) on Disposal of Fixed Assets', 'income', 'other_income', 'investing',
        'Proceeds from selling or scrapping a fixed asset less its net book value at disposal.', true)
ON CONFLICT ("code") DO NOTHING;
--> statement-breakpoint
-- Default categories for databases that already have the chart of accounts (a new database gets them from the seed).
INSERT INTO "asset_categories" ("name", "cost_account_id", "accumulated_account_id", "expense_account_id", "default_life_months")
SELECT c.name, cost.id, acc.id, exp.id, c.life
FROM (VALUES ('Computers & IT equipment', 36), ('Office equipment', 60), ('Furniture & fittings', 60), ('Renovation & fit-out', 60)) AS c(name, life)
JOIN "accounts" cost ON cost.code = '1500'
JOIN "accounts" acc ON acc.code = '1510'
JOIN "accounts" exp ON exp.code = '6900'
ON CONFLICT ("name") DO NOTHING;
--> statement-breakpoint
-- Fixed-asset accounts follow the asset register: only asset documents, depreciation runs and supplier invoices
-- post to them. Everything else from 0006 is unchanged.
CREATE OR REPLACE FUNCTION jm_check_control_accounts() RETURNS trigger AS $$
DECLARE
  v_source text;
  v_reversal uuid;
  v_code text;
  v_subtype text;
BEGIN
  SELECT e.source_type, e.reversal_of_id INTO v_source, v_reversal FROM journal_entries e WHERE e.id = NEW.journal_entry_id;
  -- A reversal mirrors an entry that was itself allowed (voiding an older document must keep working).
  IF v_reversal IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT code, subtype INTO v_code, v_subtype FROM accounts WHERE id = NEW.account_id;
  IF v_subtype = 'fixed_asset' THEN
    IF v_source IN ('manual', 'bank_statement', 'expense', 'expense_claim') THEN
      RAISE EXCEPTION 'Account % is a fixed-asset account kept in step with the asset register; record the asset under Accounting → Fixed assets', v_code USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF v_code NOT IN ('1100', '1200', '2000', '2100') THEN
    RETURN NEW;
  END IF;
  IF v_source = 'manual' THEN
    IF v_code IN ('1200', '2100') THEN
      RAISE EXCEPTION 'Account % is posted only by stock and purchasing documents; use a stock adjustment, goods receipt or supplier invoice', v_code USING ERRCODE = 'check_violation';
    END IF;
    IF v_code = '2000' AND NEW.supplier_id IS NULL THEN
      RAISE EXCEPTION 'A manual journal line on accounts payable (2000) must name the supplier' USING ERRCODE = 'check_violation';
    END IF;
    IF v_code = '1100' AND NEW.customer_id IS NULL THEN
      RAISE EXCEPTION 'A manual journal line on accounts receivable (1100) must name the customer' USING ERRCODE = 'check_violation';
    END IF;
  ELSIF v_source IN ('bank_statement', 'expense', 'expense_claim') THEN
    RAISE EXCEPTION 'Account % is a control account and cannot be posted from a % entry; record the supplier payment, customer receipt or stock document instead', v_code, v_source USING ERRCODE = 'check_violation';
  ELSIF v_source = 'supplier_invoice' AND v_code IN ('1100', '1200') THEN
    RAISE EXCEPTION 'A supplier invoice line cannot post to account %; receive stock with a goods receipt and invoice it against 2100', v_code USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
