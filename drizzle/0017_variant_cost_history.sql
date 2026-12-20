CREATE TABLE "variant_cost_history" (
	"id" bigserial PRIMARY KEY NOT NULL,
	"variant_id" uuid NOT NULL,
	"effective_at" timestamp with time zone DEFAULT now() NOT NULL,
	"avg_cost" numeric(14, 4),
	"shopify_unit_cost" numeric(14, 4),
	"source" text DEFAULT 'change' NOT NULL
);
--> statement-breakpoint
ALTER TABLE "variant_cost_history" ADD CONSTRAINT "variant_cost_history_variant_id_variants_id_fk" FOREIGN KEY ("variant_id") REFERENCES "public"."variants"("id") ON DELETE cascade ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "variant_cost_history_idx" ON "variant_cost_history" USING btree ("variant_id","effective_at");--> statement-breakpoint
-- A cost change takes effect at the document's business time when the application sets jm.cost_effective_at
-- for the transaction (a goods receipt posted late), otherwise at the moment it is made.
CREATE OR REPLACE FUNCTION jm_record_variant_cost() RETURNS trigger AS $$
DECLARE
  eff timestamptz := COALESCE(NULLIF(current_setting('jm.cost_effective_at', true), '')::timestamptz, clock_timestamp());
BEGIN
  IF TG_OP = 'INSERT' OR NEW.avg_cost IS DISTINCT FROM OLD.avg_cost OR NEW.shopify_unit_cost IS DISTINCT FROM OLD.shopify_unit_cost THEN
    INSERT INTO variant_cost_history (variant_id, effective_at, avg_cost, shopify_unit_cost, source)
    VALUES (NEW.id, eff, NEW.avg_cost, NEW.shopify_unit_cost, 'change');
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
--> statement-breakpoint
CREATE TRIGGER variants_cost_history AFTER INSERT OR UPDATE OF avg_cost, shopify_unit_cost ON variants FOR EACH ROW EXECUTE FUNCTION jm_record_variant_cost();
--> statement-breakpoint
INSERT INTO variant_cost_history (variant_id, effective_at, avg_cost, shopify_unit_cost, source)
SELECT id, updated_at, avg_cost, shopify_unit_cost, 'backfill' FROM variants;
