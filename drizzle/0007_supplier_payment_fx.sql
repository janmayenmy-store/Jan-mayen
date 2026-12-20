ALTER TABLE "supplier_payment_allocations" ADD COLUMN "fx_difference_myr" numeric(14, 2) DEFAULT '0' NOT NULL;--> statement-breakpoint
-- Account for realised exchange differences on settling foreign-currency supplier invoices (seeded on new installs).
INSERT INTO "accounts" ("code", "name", "type", "subtype", "cash_flow_category", "description", "is_system")
VALUES ('4910', 'Realised Foreign Exchange Gain / (Loss)', 'income', 'other_income', 'operating',
        'Difference between the ringgit booked on a foreign-currency supplier invoice and the ringgit paid to settle it.', true)
ON CONFLICT ("code") DO NOTHING;
