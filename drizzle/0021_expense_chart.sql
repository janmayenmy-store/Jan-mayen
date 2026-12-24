-- Renumbers the expense accounts to the business's own chart (src/lib/db/seed-data.ts).
--
-- Each old account that has a counterpart in the new chart is re-coded in place, so its id, postings, expense
-- categories and links move with it. An old account with no counterpart is deleted when nothing refers to it;
-- otherwise it is kept, with its history, under a free 69xx code and "(was nnnn)" after its name.
-- Pay items and draft payroll lines, which refer to accounts by code, follow the same mapping.
-- The new accounts themselves are added by the reference-data seed (npm run db:seed). 6050 is added here too,
-- because payroll posts to it.
--
-- On a new database the accounts table is still empty when this runs, and every statement does nothing.
DO $$
DECLARE
  m record;
  legacy_code text;
BEGIN
  CREATE TEMP TABLE _expense_map (old text PRIMARY KEY, new text, name text, subtype text, is_system boolean, description text, final text) ON COMMIT DROP;
  INSERT INTO _expense_map (old, new, name, subtype, is_system, description) VALUES
    ('5000', '5000', 'Cost of sales', 'cogs', true, 'Cost of the stock sold, posted automatically at its average cost when an order is fulfilled.'),
    ('5010', '5060', 'Inventory shrinkage and write-offs', 'cogs', true, NULL),
    ('5020', '5070', 'Purchase return cost variance', 'cogs', true, 'Average cost of goods returned to suppliers less the supplier''s price credited for them: landed charges on returned goods and average-cost blending.'),
    ('6000', '6410', 'Advertising', 'marketing', false, NULL),
    ('6010', NULL, NULL, NULL, NULL, NULL),
    ('6020', '6440', 'Gifts and samples', 'marketing', true, 'Includes stock given away as samples or gifts, written off from inventory at average cost.'),
    ('6100', '6240', 'Postage and courier', 'opex', true, 'Includes delivery of customer orders.'),
    ('6110', '5050', 'Packaging', 'cogs', false, NULL),
    ('6200', '6615', 'Payment gateway fees', 'opex', true, 'Fees deducted by Shopify Payments and other gateways, posted automatically with each payout.'),
    ('6300', NULL, NULL, NULL, NULL, NULL),
    ('6310', '6230', 'Software subscriptions', 'opex', false, NULL),
    ('6400', '6510', 'Audit and accounting', 'opex', false, NULL),
    ('6500', '6010', 'Salaries and wages', 'opex', true, NULL),
    ('6510', '6040', 'EPF (employer)', 'opex', true, NULL),
    ('6520', '6060', 'HRD levy', 'opex', true, NULL),
    ('6600', '6110', 'Rent', 'opex', false, NULL),
    ('6700', NULL, NULL, NULL, NULL, NULL),
    ('6800', '6610', 'Bank charges', 'opex', true, NULL),
    ('6900', '6640', 'Depreciation', 'opex', true, NULL),
    ('6990', '6690', 'Miscellaneous', 'opex', true, NULL);

  -- Only the expense accounts this ERP seeded are moved; anything added under another code is left alone.
  DELETE FROM _expense_map x WHERE NOT EXISTS (SELECT 1 FROM accounts a WHERE a.code = x.old AND a.type = 'expense');
  IF NOT EXISTS (SELECT 1 FROM _expense_map) THEN
    RETURN;
  END IF;

  -- Free the old codes first: the unique index on code is checked row by row.
  UPDATE accounts a SET code = 'old-' || a.code FROM _expense_map x WHERE a.code = x.old AND a.type = 'expense';

  FOR m IN SELECT * FROM _expense_map ORDER BY old LOOP
    IF m.new IS NOT NULL AND NOT EXISTS (SELECT 1 FROM accounts WHERE code = m.new) THEN
      UPDATE accounts SET code = m.new, name = m.name, subtype = m.subtype, is_system = m.is_system, description = m.description
        WHERE code = 'old-' || m.old;
      UPDATE _expense_map SET final = m.new WHERE old = m.old;
    ELSE
      BEGIN
        DELETE FROM expense_categories WHERE account_id = (SELECT id FROM accounts WHERE code = 'old-' || m.old);
        DELETE FROM accounts WHERE code = 'old-' || m.old;
        UPDATE _expense_map SET final = NULL WHERE old = m.old;
      EXCEPTION WHEN foreign_key_violation THEN
        SELECT c::text INTO legacy_code FROM generate_series(6900, 6989) c
          WHERE NOT EXISTS (SELECT 1 FROM accounts WHERE code = c::text) ORDER BY c LIMIT 1;
        IF legacy_code IS NULL THEN
          RAISE EXCEPTION 'No free code in 6900-6989 for old account %', m.old;
        END IF;
        UPDATE accounts SET code = legacy_code, name = name || ' (was ' || m.old || ')', is_system = false
          WHERE code = 'old-' || m.old;
        UPDATE _expense_map SET final = legacy_code WHERE old = m.old;
      END;
    END IF;
  END LOOP;

  -- Expense categories take the new account names, unless another category already has that name.
  UPDATE expense_categories c SET name = a.name, is_marketing = (a.subtype = 'marketing')
    FROM accounts a, _expense_map x
    WHERE c.account_id = a.id AND a.code = x.final AND x.new IS NOT NULL AND x.final = x.new
      AND NOT EXISTS (SELECT 1 FROM expense_categories o WHERE o.name = a.name AND o.id <> c.id);

  -- Pay items and payroll lines refer to accounts by code.
  UPDATE pay_item_types p SET account_code = x.final FROM _expense_map x WHERE p.account_code = x.old AND x.final IS NOT NULL;
  UPDATE payroll_item_lines l SET account_code = x.final FROM _expense_map x WHERE l.account_code = x.old AND x.final IS NOT NULL;
  UPDATE pay_item_types SET account_code = '6020' WHERE code IN ('ALLOWANCE', 'OVERTIME', 'TRAVEL') AND account_code = '6010';
  UPDATE pay_item_types SET account_code = '6030' WHERE code IN ('BONUS', 'COMMISSION') AND account_code = '6010';

  INSERT INTO accounts (code, name, type, subtype, is_system) VALUES ('6020', 'Overtime and allowances', 'expense', 'opex', true) ON CONFLICT (code) DO NOTHING;
  INSERT INTO accounts (code, name, type, subtype, is_system) VALUES ('6030', 'Bonus and commission', 'expense', 'opex', true) ON CONFLICT (code) DO NOTHING;
  INSERT INTO accounts (code, name, type, subtype, is_system) VALUES ('6050', 'SOCSO and EIS (employer)', 'expense', 'opex', true) ON CONFLICT (code) DO NOTHING;
END $$;
