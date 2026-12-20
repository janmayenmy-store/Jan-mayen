-- Segregation of duties in the database: whoever raised or prepared a record cannot approve it.
-- Checked only when the approver is set or changes, so records approved before this rule existed can still move on
-- (be sent, closed, paid); the application also refuses anyone who edited the record, from the audit log.
CREATE OR REPLACE FUNCTION jm_no_self_approval() RETURNS trigger AS $$
DECLARE
  n jsonb := to_jsonb(NEW);
  approver text := n->>TG_ARGV[0];
  i int;
BEGIN
  IF approver IS NULL OR n->>'status' = 'cancelled' THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (to_jsonb(OLD)->>TG_ARGV[0]) IS NOT DISTINCT FROM approver THEN
    RETURN NEW;
  END IF;
  FOR i IN 1 .. TG_NARGS - 1 LOOP
    IF n->>TG_ARGV[i] = approver THEN
      RAISE EXCEPTION 'The person who raised or prepared this % cannot approve it', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = 'check_violation';
    END IF;
  END LOOP;
  -- Leave and claims: nor can the employee whose request it is.
  IF TG_TABLE_NAME IN ('leave_requests', 'expense_claims') AND EXISTS (SELECT 1 FROM employees e WHERE e.id = (n->>'employee_id')::uuid AND e.user_id::text = approver) THEN
    RAISE EXCEPTION 'An employee cannot decide their own %', replace(TG_TABLE_NAME, '_', ' ') USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER purchase_requisitions_no_self_approval BEFORE INSERT OR UPDATE OF approved_by ON purchase_requisitions FOR EACH ROW EXECUTE FUNCTION jm_no_self_approval('approved_by', 'requested_by');
--> statement-breakpoint
CREATE TRIGGER purchase_orders_no_self_approval BEFORE INSERT OR UPDATE OF approved_by ON purchase_orders FOR EACH ROW EXECUTE FUNCTION jm_no_self_approval('approved_by', 'created_by');
--> statement-breakpoint
CREATE TRIGGER payroll_runs_no_self_approval BEFORE INSERT OR UPDATE OF approved_by ON payroll_runs FOR EACH ROW EXECUTE FUNCTION jm_no_self_approval('approved_by', 'created_by');
--> statement-breakpoint
CREATE TRIGGER statutory_rule_sets_no_self_verification BEFORE INSERT OR UPDATE OF verified_by ON statutory_rule_sets FOR EACH ROW EXECUTE FUNCTION jm_no_self_approval('verified_by', 'created_by');
--> statement-breakpoint
CREATE TRIGGER leave_requests_no_self_decision BEFORE INSERT OR UPDATE OF decided_by ON leave_requests FOR EACH ROW EXECUTE FUNCTION jm_no_self_approval('decided_by', 'created_by');
--> statement-breakpoint
CREATE TRIGGER expense_claims_no_self_decision BEFORE INSERT OR UPDATE OF decided_by ON expense_claims FOR EACH ROW EXECUTE FUNCTION jm_no_self_approval('decided_by', 'created_by');
