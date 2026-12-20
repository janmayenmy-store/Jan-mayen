-- Phase 0 ledger integrity (audit findings C2 and C3).
--
-- 1. Journal entry headers are immutable: no change of date, number, source or status after posting,
--    and no deletion. Corrections are reversing entries. The only change allowed is clearing created_by
--    when a user account is deleted (the audit log keeps who posted it).
-- 2. Lines can only be added to an entry in the transaction that created it, so nobody can slip new lines
--    into an old entry (for example into a locked period).
-- 3. The session-setting bypass (jm.allow_ledger_maintenance) is removed: any database session could switch
--    it on, including the application's own. Genuine repairs are made by the database owner in a reviewed
--    migration.
-- 4. Control accounts (1100 receivables, 1200 inventory, 2000 payables, 2100 goods received not invoiced)
--    are posted only by the documents that keep their subledgers. Manual journals may touch 2000 or 1100
--    only when the line names the supplier or customer, so the subledger can include the adjustment.

-- 1. Entry headers -------------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION jm_protect_journal_entries() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'posted' THEN
      RAISE EXCEPTION 'New journal entries must be posted; status % is not allowed', NEW.status USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Journal entries cannot be deleted; post a reversing entry instead' USING ERRCODE = 'check_violation';
  END IF;
  -- UPDATE: only created_by may be cleared (ON DELETE SET NULL from users).
  IF NEW.created_by IS NULL AND (to_jsonb(NEW) - 'created_by') = (to_jsonb(OLD) - 'created_by') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Posted journal entries cannot be changed (date, number, source or status); post a reversing entry instead' USING ERRCODE = 'check_violation';
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS journal_entries_immutable ON journal_entries;
--> statement-breakpoint
CREATE TRIGGER journal_entries_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION jm_protect_journal_entries();
--> statement-breakpoint

-- 2 + 3. Lines: insert only with their entry, never change amounts or accounts, never delete; no bypass.
CREATE OR REPLACE FUNCTION jm_protect_posted_lines() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    -- now() is the transaction start time, the same value the entry's created_at default took when the
    -- entry was inserted in this transaction (savepoints included).
    IF NOT EXISTS (SELECT 1 FROM journal_entries WHERE id = NEW.journal_entry_id AND created_at = now()) THEN
      RAISE EXCEPTION 'Lines can only be added when their journal entry is created; post a new entry instead' USING ERRCODE = 'check_violation';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.debit <> OLD.debit OR NEW.credit <> OLD.credit OR NEW.account_id <> OLD.account_id OR NEW.journal_entry_id <> OLD.journal_entry_id) THEN
    RAISE EXCEPTION 'Posted journal lines cannot be changed; post a reversing entry instead' USING ERRCODE = 'check_violation';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Posted journal lines cannot be deleted; post a reversing entry instead' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
DROP TRIGGER IF EXISTS journal_lines_immutable ON journal_lines;
--> statement-breakpoint
CREATE TRIGGER journal_lines_immutable
  BEFORE INSERT OR UPDATE OR DELETE ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION jm_protect_posted_lines();
--> statement-breakpoint

-- 4. Control accounts ----------------------------------------------------------------------------------
CREATE OR REPLACE FUNCTION jm_check_control_accounts() RETURNS trigger AS $$
DECLARE
  v_source text;
  v_reversal uuid;
  v_code text;
BEGIN
  SELECT e.source_type, e.reversal_of_id INTO v_source, v_reversal FROM journal_entries e WHERE e.id = NEW.journal_entry_id;
  -- A reversal mirrors an entry that was itself allowed (voiding an older document must keep working).
  IF v_reversal IS NOT NULL THEN
    RETURN NEW;
  END IF;
  SELECT code INTO v_code FROM accounts WHERE id = NEW.account_id;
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
--> statement-breakpoint
DROP TRIGGER IF EXISTS journal_lines_control_accounts ON journal_lines;
--> statement-breakpoint
CREATE TRIGGER journal_lines_control_accounts
  BEFORE INSERT ON journal_lines
  FOR EACH ROW EXECUTE FUNCTION jm_check_control_accounts();
