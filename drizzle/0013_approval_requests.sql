CREATE TABLE "approval_requests" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"request_no" text NOT NULL,
	"document_type" text NOT NULL,
	"payload" jsonb NOT NULL,
	"document_id" uuid,
	"amount_myr" numeric(14, 2) NOT NULL,
	"summary" text NOT NULL,
	"status" text DEFAULT 'pending' NOT NULL,
	"requested_by" uuid NOT NULL,
	"prepared_by" uuid NOT NULL,
	"requested_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_note" text,
	"result_type" text,
	"result_id" uuid,
	"result_ref" text,
	CONSTRAINT "approval_requests_request_no_unique" UNIQUE("request_no"),
	CONSTRAINT "approval_requests_type_check" CHECK (document_type IN ('manual_journal', 'journal_reversal', 'expense', 'expense_void', 'supplier_invoice', 'supplier_invoice_void', 'supplier_payment', 'supplier_payment_void')),
	CONSTRAINT "approval_requests_status_check" CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
	CONSTRAINT "approval_requests_amount_check" CHECK (amount_myr >= 0),
	CONSTRAINT "approval_requests_decision_check" CHECK ((status = 'pending') = (decided_at IS NULL)),
	CONSTRAINT "approval_requests_no_self_approval" CHECK (status NOT IN ('approved', 'rejected') OR (decided_by IS NOT NULL AND decided_by <> requested_by AND decided_by <> prepared_by)),
	CONSTRAINT "approval_requests_result_check" CHECK (status <> 'approved' OR result_type IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_requested_by_users_id_fk" FOREIGN KEY ("requested_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_prepared_by_users_id_fk" FOREIGN KEY ("prepared_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "approval_requests" ADD CONSTRAINT "approval_requests_decided_by_users_id_fk" FOREIGN KEY ("decided_by") REFERENCES "public"."users"("id") ON DELETE no action ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "approval_requests_status_idx" ON "approval_requests" USING btree ("status","requested_at");--> statement-breakpoint
CREATE INDEX "approval_requests_document_idx" ON "approval_requests" USING btree ("document_id");--> statement-breakpoint
CREATE INDEX "approval_requests_result_idx" ON "approval_requests" USING btree ("result_type","result_id");--> statement-breakpoint
CREATE UNIQUE INDEX "approval_requests_one_pending_uq" ON "approval_requests" USING btree ("document_type","document_id") WHERE status = 'pending' AND document_id IS NOT NULL;--> statement-breakpoint
-- An approval request is a control record: what was asked for cannot change after it is raised, and a decision cannot be changed or deleted.
CREATE OR REPLACE FUNCTION jm_protect_approval_requests() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Approval request % cannot be deleted', OLD.request_no USING ERRCODE = 'check_violation';
  END IF;
  IF OLD.status <> 'pending' THEN
    RAISE EXCEPTION 'Approval request % is % and cannot be changed', OLD.request_no, OLD.status USING ERRCODE = 'check_violation';
  END IF;
  IF NEW.request_no IS DISTINCT FROM OLD.request_no OR NEW.document_type IS DISTINCT FROM OLD.document_type OR NEW.payload IS DISTINCT FROM OLD.payload
     OR NEW.document_id IS DISTINCT FROM OLD.document_id OR NEW.amount_myr IS DISTINCT FROM OLD.amount_myr OR NEW.summary IS DISTINCT FROM OLD.summary
     OR NEW.requested_by IS DISTINCT FROM OLD.requested_by OR NEW.prepared_by IS DISTINCT FROM OLD.prepared_by OR NEW.requested_at IS DISTINCT FROM OLD.requested_at THEN
    RAISE EXCEPTION 'What approval request % asks for cannot be changed; cancel it and raise a new one', OLD.request_no USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER approval_requests_protect BEFORE UPDATE OR DELETE ON approval_requests FOR EACH ROW EXECUTE FUNCTION jm_protect_approval_requests();
