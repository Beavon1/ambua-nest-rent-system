ALTER TABLE agencies ADD COLUMN IF NOT EXISTS commission_type_default TEXT NOT NULL DEFAULT 'percent';
--> statement-breakpoint
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_commission_flat DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_grace_days_default INTEGER NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS settlement_start_day_default INTEGER NOT NULL DEFAULT 15;
--> statement-breakpoint
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS settlement_end_day_default INTEGER NOT NULL DEFAULT 15;
--> statement-breakpoint
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS settlement_month_offset_default INTEGER NOT NULL DEFAULT 1;
--> statement-breakpoint
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_due_day_default INTEGER;
--> statement-breakpoint
UPDATE agencies SET rent_due_day_default = COALESCE((
  SELECT r.rent_due_day FROM reminder_schedules r WHERE r.agency_id = agencies.id LIMIT 1
), 5) WHERE rent_due_day_default IS NULL;
--> statement-breakpoint
ALTER TABLE agencies ALTER COLUMN rent_due_day_default SET DEFAULT 5;
--> statement-breakpoint
ALTER TABLE agencies ALTER COLUMN rent_due_day_default SET NOT NULL;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS commission_flat DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_due_day INTEGER;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_grace_days INTEGER;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS settlement_start_day INTEGER;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS settlement_end_day INTEGER;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS settlement_month_offset INTEGER;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS commission_type TEXT;
--> statement-breakpoint
UPDATE plots SET
  settlement_start_day = CASE WHEN plots.payout_day <> 15 THEN plots.payout_day END,
  settlement_end_day = CASE WHEN plots.payout_day <> 15 THEN plots.payout_day END,
  commission_type = CASE WHEN plots.commission_rate = a.default_commission_rate THEN '' ELSE 'percent' END
FROM agencies a WHERE a.id = plots.agency_id AND plots.commission_type IS NULL;
--> statement-breakpoint
ALTER TABLE plots ALTER COLUMN commission_type SET DEFAULT '';
--> statement-breakpoint
ALTER TABLE plots ALTER COLUMN commission_type SET NOT NULL;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS commission_type TEXT NOT NULL DEFAULT 'percent';
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS commission_flat DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS settlement_end_date TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS settled_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS amount_due_to_agency DOUBLE PRECISION;
--> statement-breakpoint
UPDATE landlord_payout_batches SET
  amount_due_to_agency = CASE WHEN collection_mode = 'direct_to_landlord' THEN commission_amount + expenses_amount ELSE 0 END,
  net_landlord_payable = CASE WHEN collection_mode = 'direct_to_landlord' THEN 0 ELSE net_landlord_payable END,
  settled_amount = CASE WHEN status <> 'paid' THEN 0
    WHEN collection_mode = 'direct_to_landlord' THEN commission_amount + expenses_amount
    ELSE net_landlord_payable END,
  settlement_end_date = payout_due_date
WHERE amount_due_to_agency IS NULL;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ALTER COLUMN amount_due_to_agency SET DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ALTER COLUMN amount_due_to_agency SET NOT NULL;
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS settlement_payments (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  batch_id TEXT NOT NULL REFERENCES landlord_payout_batches(id) ON DELETE CASCADE,
  amount DOUBLE PRECISION NOT NULL,
  reference_code TEXT NOT NULL,
  rail TEXT NOT NULL DEFAULT '',
  paid_date TEXT NOT NULL,
  recorded_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_settlement_payment_ref ON settlement_payments(batch_id, reference_code);
--> statement-breakpoint
ALTER TABLE landlord_agreements ADD COLUMN IF NOT EXISTS management_fee_flat DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_agreements ADD COLUMN IF NOT EXISTS collection_mode TEXT NOT NULL DEFAULT 'agency_collected_remit';
--> statement-breakpoint
ALTER TABLE landlord_agreements ADD COLUMN IF NOT EXISTS settlement_label TEXT NOT NULL DEFAULT '';
