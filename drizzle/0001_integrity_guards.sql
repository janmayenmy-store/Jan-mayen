-- Integrity guards that must hold no matter which code path writes the data.

-- 1. Every posted journal entry must balance (sum of debits = sum of credits) and have at least two lines.
--    Deferred to commit so an entry and its lines can be inserted in one transaction.
CREATE OR REPLACE FUNCTION jm_check_journal_balanced() RETURNS trigger AS $$
DECLARE
  v_entry uuid;
  v_debit numeric;
  v_credit numeric;
  v_lines int;
  v_status text;
BEGIN
  v_entry := COALESCE(NEW.journal_entry_id, OLD.journal_entry_id);
  SELECT status INTO v_status FROM journal_entries WHERE id = v_entry;
  IF v_status IS NULL OR v_status = 'void' THEN
    RETURN NULL;
  END IF;
  SELECT COALESCE(SUM(debit),0), COALESCE(SUM(credit),0), COUNT(*) INTO v_debit, v_credit, v_lines
    FROM journal_lines WHERE journal_entry_id = v_entry;
  IF v_lines < 2 THEN
    RAISE EXCEPTION 'Journal entry % must have at least two lines', v_entry USING ERRCODE = 'check_violation';
  END IF;
  IF v_debit <> v_credit THEN
    RAISE EXCEPTION 'Journal entry % is unbalanced: debit % <> credit %', v_entry, v_debit, v_credit USING ERRCODE = 'check_violation';
  END IF;
  RETURN NULL;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER journal_lines_balanced
  AFTER INSERT OR UPDATE OR DELETE ON journal_lines
  DEFERRABLE INITIALLY DEFERRED
  FOR EACH ROW EXECUTE FUNCTION jm_check_journal_balanced();
--> statement-breakpoint

-- 2. Posted journal lines are immutable; corrections are made with reversing entries.
CREATE OR REPLACE FUNCTION jm_protect_posted_lines() RETURNS trigger AS $$
BEGIN
  IF current_setting('jm.allow_ledger_maintenance', true) = 'on' THEN
    RETURN COALESCE(NEW, OLD);
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.debit <> OLD.debit OR NEW.credit <> OLD.credit OR NEW.account_id <> OLD.account_id OR NEW.journal_entry_id <> OLD.journal_entry_id) THEN
    RAISE EXCEPTION 'Posted journal lines cannot be changed; post a reversing entry instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' AND EXISTS (SELECT 1 FROM journal_entries WHERE id = OLD.journal_entry_id AND status = 'posted') THEN
    RAISE EXCEPTION 'Posted journal lines cannot be deleted; post a reversing entry instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER journal_lines_immutable
  BEFORE UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION jm_protect_posted_lines();
--> statement-breakpoint

-- 3. Accounting period lock: no entries dated on/before settings.accounting.lockDate.
CREATE OR REPLACE FUNCTION jm_check_period_lock() RETURNS trigger AS $$
DECLARE
  v_lock date;
BEGIN
  SELECT NULLIF(value->>'lockDate','')::date INTO v_lock FROM settings WHERE key = 'accounting';
  IF v_lock IS NOT NULL AND NEW.entry_date <= v_lock THEN
    RAISE EXCEPTION 'Accounting period is locked up to %; entry dated % rejected', v_lock, NEW.entry_date USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER journal_entries_period_lock
  BEFORE INSERT ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION jm_check_period_lock();
--> statement-breakpoint

-- 4. Stock buckets can never go below zero in ERP-managed warehouses.
ALTER TABLE stock_levels ADD CONSTRAINT stock_levels_damaged_ck CHECK (damaged >= 0);
--> statement-breakpoint

-- 5. Audit log is append-only.
CREATE OR REPLACE FUNCTION jm_audit_append_only() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'audit_logs is append-only' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER audit_logs_append_only
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION jm_audit_append_only();
--> statement-breakpoint

-- 6. Money columns on journal lines must be whole sen.
ALTER TABLE journal_lines ADD CONSTRAINT journal_lines_scale_ck CHECK (debit = round(debit, 2) AND credit = round(credit, 2));
