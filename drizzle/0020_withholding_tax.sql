CREATE TABLE "supplier_invoice_withholdings" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"supplier_invoice_id" uuid NOT NULL,
	"code_id" uuid NOT NULL,
	"code" text NOT NULL,
	"section" text NOT NULL,
	"form" text NOT NULL,
	"base_myr" numeric(14, 2) NOT NULL,
	"rate_pct" numeric(6, 3) NOT NULL,
	"amount_myr" numeric(14, 2) NOT NULL,
	"rate_note" text,
	"credited_on" date,
	"due_on" date,
	"remittance_id" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "withholding_remittances" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"remittance_no" text NOT NULL,
	"form" text NOT NULL,
	"payment_date" date NOT NULL,
	"bank_account_id" uuid NOT NULL,
	"amount_myr" numeric(14, 2) NOT NULL,
	"reference" text,
	"note" text,
	"status" text DEFAULT 'posted' NOT NULL,
	"voided_at" timestamp with time zone,
	"voided_by" uuid,
	"void_reason" text,
	"created_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withholding_remittances_remittance_no_unique" UNIQUE("remittance_no")
);
--> statement-breakpoint
CREATE TABLE "withholding_tax_codes" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"code" text NOT NULL,
	"label" text NOT NULL,
	"section" text NOT NULL,
	"rate_pct" numeric(6, 3) NOT NULL,
	"base" text DEFAULT 'gross' NOT NULL,
	"form" text NOT NULL,
	"source" text NOT NULL,
	"active" boolean DEFAULT true NOT NULL,
	"confirmed_by" uuid,
	"confirmed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "withholding_tax_codes_code_unique" UNIQUE("code")
);
--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD COLUMN "withheld_myr" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "withholding_code_id" uuid;--> statement-breakpoint
ALTER TABLE "supplier_invoice_withholdings" ADD CONSTRAINT "supplier_invoice_withholdings_supplier_invoice_id_supplier_invoices_id_fk" FOREIGN KEY ("supplier_invoice_id") REFERENCES "public"."supplier_invoices"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_withholdings" ADD CONSTRAINT "supplier_invoice_withholdings_code_id_withholding_tax_codes_id_fk" FOREIGN KEY ("code_id") REFERENCES "public"."withholding_tax_codes"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "supplier_invoice_withholdings" ADD CONSTRAINT "supplier_invoice_withholdings_remittance_id_withholding_remittances_id_fk" FOREIGN KEY ("remittance_id") REFERENCES "public"."withholding_remittances"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withholding_remittances" ADD CONSTRAINT "withholding_remittances_bank_account_id_bank_accounts_id_fk" FOREIGN KEY ("bank_account_id") REFERENCES "public"."bank_accounts"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withholding_remittances" ADD CONSTRAINT "withholding_remittances_voided_by_users_id_fk" FOREIGN KEY ("voided_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withholding_remittances" ADD CONSTRAINT "withholding_remittances_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "withholding_tax_codes" ADD CONSTRAINT "withholding_tax_codes_confirmed_by_users_id_fk" FOREIGN KEY ("confirmed_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "supplier_invoice_withholdings_inv_idx" ON "supplier_invoice_withholdings" USING btree ("supplier_invoice_id");--> statement-breakpoint
CREATE INDEX "supplier_invoice_withholdings_rem_idx" ON "supplier_invoice_withholdings" USING btree ("remittance_id");--> statement-breakpoint
ALTER TABLE "suppliers" ADD CONSTRAINT "suppliers_withholding_code_id_fk" FOREIGN KEY ("withholding_code_id") REFERENCES "public"."withholding_tax_codes"("id") ON DELETE set null;--> statement-breakpoint
ALTER TABLE "withholding_tax_codes" ADD CONSTRAINT "withholding_tax_codes_base_chk" CHECK ("base" IN ('gross', 'services_in_malaysia'));--> statement-breakpoint
ALTER TABLE "withholding_tax_codes" ADD CONSTRAINT "withholding_tax_codes_rate_chk" CHECK ("rate_pct" > 0 AND "rate_pct" <= 100);--> statement-breakpoint
ALTER TABLE "withholding_remittances" ADD CONSTRAINT "withholding_remittances_status_chk" CHECK ("status" IN ('posted', 'void'));--> statement-breakpoint
ALTER TABLE "withholding_remittances" ADD CONSTRAINT "withholding_remittances_amount_chk" CHECK ("amount_myr" > 0);--> statement-breakpoint
ALTER TABLE "supplier_invoice_withholdings" ADD CONSTRAINT "supplier_invoice_withholdings_amounts_chk" CHECK ("base_myr" > 0 AND "rate_pct" >= 0 AND "rate_pct" <= 100 AND "amount_myr" >= 0);--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD CONSTRAINT "supplier_invoices_withheld_chk" CHECK ("withheld_myr" >= 0 AND "withheld_myr" <= "amount_paid_myr");--> statement-breakpoint
INSERT INTO "accounts" ("code", "name", "type", "subtype", "cash_flow_category", "description", "is_system")
VALUES ('2390', 'Withholding Tax Payable', 'liability', 'statutory_payable', 'operating',
        'Tax withheld from payments to suppliers (Income Tax Act 1967, sections 107A, 109, 109B and others), owed to LHDN within one month of paying or crediting.', true)
ON CONFLICT ("code") DO NOTHING;--> statement-breakpoint
CREATE OR REPLACE FUNCTION jm_guard_withholding() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.credited_on IS NOT NULL THEN
      RAISE EXCEPTION 'Withholding tax on a posted invoice cannot be removed; void the invoice instead';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.credited_on IS NOT NULL THEN
    IF NEW.supplier_invoice_id IS DISTINCT FROM OLD.supplier_invoice_id OR NEW.code_id IS DISTINCT FROM OLD.code_id
       OR NEW.code IS DISTINCT FROM OLD.code OR NEW.section IS DISTINCT FROM OLD.section OR NEW.form IS DISTINCT FROM OLD.form
       OR NEW.base_myr IS DISTINCT FROM OLD.base_myr OR NEW.rate_pct IS DISTINCT FROM OLD.rate_pct
       OR NEW.amount_myr IS DISTINCT FROM OLD.amount_myr OR NEW.rate_note IS DISTINCT FROM OLD.rate_note
       OR NEW.credited_on IS DISTINCT FROM OLD.credited_on OR NEW.due_on IS DISTINCT FROM OLD.due_on THEN
      RAISE EXCEPTION 'Withholding tax on a posted invoice cannot change';
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER jm_guard_withholding BEFORE UPDATE OR DELETE ON "supplier_invoice_withholdings" FOR EACH ROW EXECUTE FUNCTION jm_guard_withholding();
