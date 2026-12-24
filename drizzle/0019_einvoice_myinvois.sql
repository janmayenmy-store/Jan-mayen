CREATE TABLE "einvoice_attempts" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"document_id" uuid NOT NULL,
	"submission_id" uuid NOT NULL,
	"environment" text NOT NULL,
	"code_number" text NOT NULL,
	"document_hash" text NOT NULL,
	"external_uuid" text,
	"status" text NOT NULL,
	"errors" jsonb,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"updated_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "einvoice_submissions" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"environment" text NOT NULL,
	"submission_uid" text,
	"status" text DEFAULT 'sending' NOT NULL,
	"document_count" integer NOT NULL,
	"response" jsonb,
	"error" text,
	"submitted_by" uuid,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"last_checked_at" timestamp with time zone
);
--> statement-breakpoint
ALTER TABLE "customers" ADD COLUMN "einvoice_profile" jsonb;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "is_consolidated" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "code_number" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "issues" jsonb DEFAULT '[]'::jsonb NOT NULL;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "currency" text DEFAULT 'MYR' NOT NULL;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "total_payable" numeric(14, 2);--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "original_document_id" uuid;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "environment" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "submitted_document" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "document_hash" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "issued_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "submitted_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "submitted_by" uuid;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "submission_uid" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "long_id" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "validated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "status_reason" text;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "created_by" uuid;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD COLUMN "updated_at" timestamp with time zone DEFAULT now() NOT NULL;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD COLUMN "supplier_einvoice_uuid" text;--> statement-breakpoint
ALTER TABLE "supplier_invoices" ADD COLUMN "customs_form_ref" text;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "einvoice_profile" jsonb;--> statement-breakpoint
ALTER TABLE "suppliers" ADD COLUMN "self_billed_classification" text;--> statement-breakpoint
ALTER TABLE "einvoice_attempts" ADD CONSTRAINT "einvoice_attempts_document_id_einvoice_documents_id_fk" FOREIGN KEY ("document_id") REFERENCES "public"."einvoice_documents"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_attempts" ADD CONSTRAINT "einvoice_attempts_submission_id_einvoice_submissions_id_fk" FOREIGN KEY ("submission_id") REFERENCES "public"."einvoice_submissions"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_submissions" ADD CONSTRAINT "einvoice_submissions_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "einvoice_attempts_doc_idx" ON "einvoice_attempts" USING btree ("document_id");--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_submissions_uid_uq" ON "einvoice_submissions" USING btree ("submission_uid");--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_submitted_by_users_id_fk" FOREIGN KEY ("submitted_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_created_by_users_id_fk" FOREIGN KEY ("created_by") REFERENCES "public"."users"("id") ON DELETE set null ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "einvoice_code_number_uq" ON "einvoice_documents" USING btree ("code_number");--> statement-breakpoint
CREATE INDEX "einvoice_status_idx" ON "einvoice_documents" USING btree ("status");--> statement-breakpoint
CREATE INDEX "einvoice_external_uuid_idx" ON "einvoice_documents" USING btree ("external_uuid");--> statement-breakpoint
-- Hand-written: documents prepared before this release used a simplified payload. Nothing was ever submitted
-- (submission did not exist), so they become drafts that must be prepared again in the MyInvois format.
UPDATE "einvoice_documents" SET "document_type" = 'invoice', "is_consolidated" = true WHERE "document_type" = 'consolidated_invoice';--> statement-breakpoint
UPDATE "einvoice_documents" SET "document_type" = 'self_billed_invoice' WHERE "document_type" = 'self_billed';--> statement-breakpoint
UPDATE "einvoice_documents" SET "status" = 'draft', "issues" = '[{"level":"error","field":"payload","message":"Prepared in the earlier format. Prepare it again to build it in the MyInvois format."}]'::jsonb;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_original_fk" FOREIGN KEY ("original_document_id") REFERENCES "public"."einvoice_documents"("id") ON DELETE no action;--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_status_ck" CHECK ("status" IN ('draft', 'ready', 'submitted', 'valid', 'invalid', 'cancelled', 'rejection_requested'));--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_type_ck" CHECK ("document_type" IN ('invoice', 'credit_note', 'debit_note', 'refund_note', 'self_billed_invoice', 'self_billed_credit_note', 'self_billed_debit_note', 'self_billed_refund_note'));--> statement-breakpoint
ALTER TABLE "einvoice_documents" ADD CONSTRAINT "einvoice_documents_env_ck" CHECK ("environment" IS NULL OR "environment" IN ('sandbox', 'production'));--> statement-breakpoint
-- Once MyInvois has a document, its content is fixed. Status moves only forward (submitted → valid or invalid,
-- valid → cancelled or rejection requested); an invalid document may be corrected and sent again; a sandbox
-- test may be reset to draft. Submitted documents are never deleted.
CREATE OR REPLACE FUNCTION jm_guard_einvoice() RETURNS trigger AS $$
DECLARE
  locked boolean;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.submitted_document IS NOT NULL OR OLD.status NOT IN ('draft', 'ready') THEN
      RAISE EXCEPTION 'e-Invoice % has been submitted to MyInvois and cannot be deleted', COALESCE(OLD.code_number, OLD.id::text);
    END IF;
    RETURN OLD;
  END IF;
  locked := OLD.status IN ('submitted', 'valid', 'cancelled', 'rejection_requested');
  IF locked AND NEW.status IN ('draft', 'ready') THEN
    IF OLD.environment IS DISTINCT FROM 'sandbox' THEN
      RAISE EXCEPTION 'e-Invoice % is in MyInvois (%) and cannot return to draft', COALESCE(OLD.code_number, OLD.id::text), OLD.status;
    END IF;
    RETURN NEW;
  END IF;
  IF locked THEN
    IF NEW.payload IS DISTINCT FROM OLD.payload OR NEW.code_number IS DISTINCT FROM OLD.code_number
       OR NEW.document_type IS DISTINCT FROM OLD.document_type OR NEW.submitted_document IS DISTINCT FROM OLD.submitted_document
       OR NEW.document_hash IS DISTINCT FROM OLD.document_hash OR NEW.environment IS DISTINCT FROM OLD.environment
       OR NEW.issued_at IS DISTINCT FROM OLD.issued_at
       OR (OLD.external_uuid IS NOT NULL AND NEW.external_uuid IS DISTINCT FROM OLD.external_uuid) THEN
      RAISE EXCEPTION 'e-Invoice % is in MyInvois; its content cannot change', COALESCE(OLD.code_number, OLD.id::text);
    END IF;
    IF NOT (
      NEW.status = OLD.status
      OR (OLD.status = 'submitted' AND NEW.status IN ('valid', 'invalid', 'cancelled'))
      OR (OLD.status = 'valid' AND NEW.status IN ('cancelled', 'rejection_requested'))
      OR (OLD.status = 'rejection_requested' AND NEW.status IN ('cancelled', 'valid'))
    ) THEN
      RAISE EXCEPTION 'e-Invoice % cannot move from % to %', COALESCE(OLD.code_number, OLD.id::text), OLD.status, NEW.status;
    END IF;
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;--> statement-breakpoint
CREATE TRIGGER jm_guard_einvoice BEFORE UPDATE OR DELETE ON "einvoice_documents" FOR EACH ROW EXECUTE FUNCTION jm_guard_einvoice();
