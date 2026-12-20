-- Phase 2 controls: Finance splits into Accountant (prepares) and Finance Manager (approves, locks);
-- the Auditor reads and exports only. Existing Finance users keep preparing rights as Accountants.
UPDATE "users" SET "role" = 'accountant' WHERE "role" = 'finance';
--> statement-breakpoint
ALTER TABLE "users" ADD CONSTRAINT "users_role_check" CHECK ("role" IN ('super_admin', 'director', 'finance_manager', 'accountant', 'auditor', 'inventory_manager', 'marketing_manager', 'operations'));
