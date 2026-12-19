CREATE TABLE "employee_recurring_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"item_type_id" uuid NOT NULL,
	"description" text,
	"amount" numeric(14, 2) NOT NULL,
	"start_date" date,
	"end_date" date,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "employees" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_no" text NOT NULL,
	"full_name" text NOT NULL,
	"preferred_name" text,
	"user_id" uuid,
	"work_email" text,
	"phone" text,
	"department" text,
	"position" text,
	"employment_type" text DEFAULT 'permanent' NOT NULL,
	"status" text DEFAULT 'active' NOT NULL,
	"hire_date" date NOT NULL,
	"confirmation_date" date,
	"termination_date" date,
	"termination_reason" text,
	"date_of_birth" date,
	"gender" text,
	"residency" text DEFAULT 'citizen' NOT NULL,
	"identity_last4" text,
	"pii" text,
	"basic_salary" numeric(14, 2) DEFAULT '0' NOT NULL,
	"payment_method" text DEFAULT 'bank_transfer' NOT NULL,
	"epf_enabled" boolean DEFAULT true NOT NULL,
	"epf_employee_rate" numeric(5, 2),
	"epf_employer_rate" numeric(5, 2),
	"socso_enabled" boolean DEFAULT true NOT NULL,
	"socso_category" text DEFAULT 'auto' NOT NULL,
	"eis_enabled" boolean DEFAULT true NOT NULL,
	"lindung_enabled" boolean DEFAULT true NOT NULL,
	"hrd_enabled" boolean DEFAULT true NOT NULL,
	"pcb_enabled" boolean DEFAULT true NOT NULL,
	"tax_resident" boolean DEFAULT true NOT NULL,
	"pcb_category" integer DEFAULT 1 NOT NULL,
	"child_relief_units" integer DEFAULT 0 NOT NULL,
	"disabled" boolean DEFAULT false NOT NULL,
	"spouse_disabled" boolean DEFAULT false NOT NULL,
	"zakat_monthly" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tp3_year" integer,
	"tp3_gross" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tp3_epf" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tp3_pcb" numeric(14, 2) DEFAULT '0' NOT NULL,
	"tp3_zakat" numeric(14, 2) DEFAULT '0' NOT NULL,
	"notes" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "employees_pcb_category_ck" CHECK ("employees"."pcb_category" IN (1, 2, 3)),
	CONSTRAINT "employees_salary_ck" CHECK ("employees"."basic_salary" >= 0)
);
--> statement-breakpoint
CREATE TABLE "expense_claims" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"claim_no" text NOT NULL,
	"employee_id" uuid NOT NULL,
	"expense_date" date NOT NULL,
	"category_id" uuid NOT NULL,
	"description" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"receipt_ref" text,
	"status" text DEFAULT 'submitted' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"paid_via" text,
	"payroll_run_id" uuid,
	"paid_at" timestamp with time zone,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "expense_claims_claim_no_unique" UNIQUE("claim_no"),
	CONSTRAINT "expense_claims_amount_ck" CHECK ("expense_claims"."amount" > 0)
);
--> statement-breakpoint
CREATE TABLE "leave_adjustments" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"year" integer NOT NULL,
	"days" numeric(5, 1) NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "leave_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"employee_id" uuid NOT NULL,
	"leave_type_id" uuid NOT NULL,
	"start_date" date NOT NULL,
	"end_date" date NOT NULL,
	"half_day" text,
	"days" numeric(5, 1) NOT NULL,
	"reason" text,
	"status" text DEFAULT 'pending' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "leave_requests_dates_ck" CHECK ("leave_requests"."end_date" >= "leave_requests"."start_date")
);
--> statement-breakpoint
CREATE TABLE "leave_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"paid" boolean DEFAULT true NOT NULL,
	"entitlement" jsonb,
	"prorate" boolean DEFAULT false NOT NULL,
	"calendar_days" boolean DEFAULT false NOT NULL,
	"carry_forward_max" numeric(5, 1) DEFAULT '0' NOT NULL,
	"gender" text,
	"is_active" boolean DEFAULT true NOT NULL,
	"sort_order" integer DEFAULT 0 NOT NULL,
	"note" text,
	CONSTRAINT "leave_types_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "pay_item_types" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"name" text NOT NULL,
	"kind" text NOT NULL,
	"epf" boolean DEFAULT false NOT NULL,
	"socso" boolean DEFAULT false NOT NULL,
	"eis" boolean DEFAULT false NOT NULL,
	"hrd" boolean DEFAULT false NOT NULL,
	"pcb" text DEFAULT 'normal' NOT NULL,
	"account_code" text NOT NULL,
	"is_system" boolean DEFAULT false NOT NULL,
	"is_active" boolean DEFAULT true NOT NULL,
	"note" text,
	CONSTRAINT "pay_item_types_code_unique" UNIQUE("code")
);
--> statement-breakpoint
CREATE TABLE "payroll_item_lines" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"item_id" uuid NOT NULL,
	"item_type_id" uuid,
	"code" text NOT NULL,
	"description" text NOT NULL,
	"kind" text NOT NULL,
	"amount" numeric(14, 2) NOT NULL,
	"epf" boolean NOT NULL,
	"socso" boolean NOT NULL,
	"eis" boolean NOT NULL,
	"hrd" boolean NOT NULL,
	"pcb" text NOT NULL,
	"account_code" text NOT NULL,
	"source" text NOT NULL,
	"source_id" uuid,
	"sort_order" integer DEFAULT 0 NOT NULL
);
--> statement-breakpoint
CREATE TABLE "payroll_items" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_id" uuid NOT NULL,
	"employee_id" uuid NOT NULL,
	"profile" jsonb NOT NULL,
	"days_in_month" integer NOT NULL,
	"days_paid" integer NOT NULL,
	"unpaid_leave_days" numeric(5, 1) DEFAULT '0' NOT NULL,
	"basic_salary" numeric(14, 2) NOT NULL,
	"gross_pay" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total_deductions" numeric(14, 2) DEFAULT '0' NOT NULL,
	"net_pay" numeric(14, 2) DEFAULT '0' NOT NULL,
	"reimbursements" numeric(14, 2) DEFAULT '0' NOT NULL,
	"epf_wage" numeric(14, 2) DEFAULT '0' NOT NULL,
	"socso_wage" numeric(14, 2) DEFAULT '0' NOT NULL,
	"eis_wage" numeric(14, 2) DEFAULT '0' NOT NULL,
	"hrd_wage" numeric(14, 2) DEFAULT '0' NOT NULL,
	"epf_employee" numeric(14, 2) DEFAULT '0' NOT NULL,
	"epf_employer" numeric(14, 2) DEFAULT '0' NOT NULL,
	"socso_employee" numeric(14, 2) DEFAULT '0' NOT NULL,
	"socso_employer" numeric(14, 2) DEFAULT '0' NOT NULL,
	"eis_employee" numeric(14, 2) DEFAULT '0' NOT NULL,
	"eis_employer" numeric(14, 2) DEFAULT '0' NOT NULL,
	"lindung_employee" numeric(14, 2) DEFAULT '0' NOT NULL,
	"hrd_levy" numeric(14, 2) DEFAULT '0' NOT NULL,
	"gross_normal" numeric(14, 2) DEFAULT '0' NOT NULL,
	"gross_additional" numeric(14, 2) DEFAULT '0' NOT NULL,
	"epf_on_additional" numeric(14, 2) DEFAULT '0' NOT NULL,
	"reliefs" numeric(14, 2) DEFAULT '0' NOT NULL,
	"pcb" numeric(14, 2) DEFAULT '0' NOT NULL,
	"pcb_additional" numeric(14, 2) DEFAULT '0' NOT NULL,
	"pcb_override" numeric(14, 2),
	"zakat" numeric(14, 2) DEFAULT '0' NOT NULL,
	"other_deductions" numeric(14, 2) DEFAULT '0' NOT NULL,
	"employer_cost" numeric(14, 2) DEFAULT '0' NOT NULL,
	"trace" jsonb,
	"warnings" jsonb DEFAULT '[]'::jsonb NOT NULL,
	"notes" text
);
--> statement-breakpoint
CREATE TABLE "payroll_runs" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"run_no" text NOT NULL,
	"period_year" integer NOT NULL,
	"period_month" integer NOT NULL,
	"pay_date" date NOT NULL,
	"status" text DEFAULT 'draft' NOT NULL,
	"rule_set_id" uuid,
	"rule_snapshot" jsonb,
	"rule_set_verified" boolean DEFAULT false NOT NULL,
	"total_gross" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total_net" numeric(14, 2) DEFAULT '0' NOT NULL,
	"total_employer_cost" numeric(14, 2) DEFAULT '0' NOT NULL,
	"employee_count" integer DEFAULT 0 NOT NULL,
	"notes" text,
	"computed_at" timestamp with time zone,
	"created_by" uuid,
	"approved_by" uuid,
	"approved_at" timestamp with time zone,
	"journal_entry_id" uuid,
	"paid_at" timestamp with time zone,
	"paid_bank_account_id" uuid,
	"remittances" jsonb DEFAULT '{}'::jsonb NOT NULL,
	"void_reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "payroll_runs_run_no_unique" UNIQUE("run_no"),
	CONSTRAINT "payroll_runs_month_ck" CHECK ("payroll_runs"."period_month" BETWEEN 1 AND 12)
);
--> statement-breakpoint
CREATE TABLE "public_holidays" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"holiday_date" date NOT NULL,
	"name" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "public_holidays_holiday_date_unique" UNIQUE("holiday_date")
);
--> statement-breakpoint
CREATE TABLE "statutory_rule_sets" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"name" text NOT NULL,
	"effective_from" date NOT NULL,
	"rules" jsonb NOT NULL,
	"sources" text,
	"status" text DEFAULT 'draft' NOT NULL,
	"verified_by" uuid,
	"verified_at" timestamp with time zone,
	"verification_note" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "statutory_rule_sets_effective_from_unique" UNIQUE("effective_from")
);
--> statement-breakpoint
ALTER TABLE "employee_recurring_items" ADD CONSTRAINT "employee_recurring_items_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employee_recurring_items" ADD CONSTRAINT "employee_recurring_items_item_type_id_pay_item_types_id_fk" FOREIGN KEY ("item_type_id") REFERENCES "public"."pay_item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "employees" ADD CONSTRAINT "employees_user_id_users_id_fk" FOREIGN KEY ("user_id") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_category_id_expense_categories_id_fk" FOREIGN KEY ("category_id") REFERENCES "public"."expense_categories"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "expense_claims" ADD CONSTRAINT "expense_claims_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_adjustments" ADD CONSTRAINT "leave_adjustments_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_leave_type_id_leave_types_id_fk" FOREIGN KEY ("leave_type_id") REFERENCES "public"."leave_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "leave_requests" ADD CONSTRAINT "leave_requests_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_item_lines" ADD CONSTRAINT "payroll_item_lines_item_id_payroll_items_id_fk" FOREIGN KEY ("item_id") REFERENCES "public"."payroll_items"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_item_lines" ADD CONSTRAINT "payroll_item_lines_item_type_id_pay_item_types_id_fk" FOREIGN KEY ("item_type_id") REFERENCES "public"."pay_item_types"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_items" ADD CONSTRAINT "payroll_items_run_id_payroll_runs_id_fk" FOREIGN KEY ("run_id") REFERENCES "public"."payroll_runs"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_items" ADD CONSTRAINT "payroll_items_employee_id_employees_id_fk" FOREIGN KEY ("employee_id") REFERENCES "public"."employees"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_rule_set_id_statutory_rule_sets_id_fk" FOREIGN KEY ("rule_set_id") REFERENCES "public"."statutory_rule_sets"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_approved_by_users_id_fk" FOREIGN KEY ("approved_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "payroll_runs" ADD CONSTRAINT "payroll_runs_paid_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("paid_bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_rule_sets" ADD CONSTRAINT "statutory_rule_sets_verified_by_users_id_fk" FOREIGN KEY ("verified_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "statutory_rule_sets" ADD CONSTRAINT "statutory_rule_sets_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "employee_recurring_items_emp_idx" ON "employee_recurring_items" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_no_uq" ON "employees" USING btree ("employee_no");--> statement-breakpoint
CREATE UNIQUE INDEX "employees_user_uq" ON "employees" USING btree ("user_id");--> statement-breakpoint
CREATE INDEX "employees_status_idx" ON "employees" USING btree ("status");--> statement-breakpoint
CREATE INDEX "expense_claims_emp_idx" ON "expense_claims" USING btree ("employee_id");--> statement-breakpoint
CREATE INDEX "expense_claims_status_idx" ON "expense_claims" USING btree ("status");--> statement-breakpoint
CREATE INDEX "leave_adjustments_emp_idx" ON "leave_adjustments" USING btree ("employee_id","year");--> statement-breakpoint
CREATE INDEX "leave_requests_emp_idx" ON "leave_requests" USING btree ("employee_id","start_date");--> statement-breakpoint
CREATE INDEX "leave_requests_status_idx" ON "leave_requests" USING btree ("status");--> statement-breakpoint
CREATE INDEX "payroll_item_lines_item_idx" ON "payroll_item_lines" USING btree ("item_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_items_run_emp_uq" ON "payroll_items" USING btree ("run_id","employee_id");--> statement-breakpoint
CREATE INDEX "payroll_items_emp_idx" ON "payroll_items" USING btree ("employee_id");--> statement-breakpoint
CREATE UNIQUE INDEX "payroll_runs_period_uq" ON "payroll_runs" USING btree ("period_year","period_month") WHERE "payroll_runs"."status" <> 'void';--> statement-breakpoint

-- Payroll figures are frozen once a run leaves draft: items and lines of an approved, paid or void run
-- cannot be inserted, changed or deleted. Corrections are made by voiding the run (which reverses its
-- journal) and preparing a new one.
CREATE OR REPLACE FUNCTION jm_protect_payroll_items() RETURNS trigger AS $$
DECLARE
  v_run uuid;
  v_status text;
BEGIN
  IF TG_TABLE_NAME = 'payroll_items' THEN
    v_run := COALESCE(NEW.run_id, OLD.run_id);
  ELSE
    SELECT run_id INTO v_run FROM payroll_items WHERE id = COALESCE(NEW.item_id, OLD.item_id);
  END IF;
  SELECT status INTO v_status FROM payroll_runs WHERE id = v_run;
  IF v_status IS NOT NULL AND v_status <> 'draft' THEN
    RAISE EXCEPTION 'Payroll run is %, its figures can no longer be changed', v_status USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER payroll_items_frozen
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_items
  FOR EACH ROW EXECUTE FUNCTION jm_protect_payroll_items();
--> statement-breakpoint
CREATE TRIGGER payroll_item_lines_frozen
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_item_lines
  FOR EACH ROW EXECUTE FUNCTION jm_protect_payroll_items();
