-- Split / void payments, tenant portal link delivery, unit uniqueness and
-- post-signing move-in photos.
-- Additive only (also applied idempotently by src/db/bootstrap.ts at boot).
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_by_name TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_by_user_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN IF NOT EXISTS split_group_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN IF NOT EXISTS split_parent_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE payments ADD COLUMN IF NOT EXISTS deposit_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_status TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_error TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_phone TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_channel TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_message_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS delivery_at TIMESTAMPTZ;
--> statement-breakpoint
ALTER TABLE inspection_photos ADD COLUMN IF NOT EXISTS added_post_signing BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_requested_at TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_requested_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_at TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE house_inspections ADD COLUMN IF NOT EXISTS tenant_ack_name TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_payments_split_group ON payments(split_group_id);
--> statement-breakpoint
-- The M-Pesa unique indexes now ignore split allocations (which share one
-- verified code) and voided rows. Existing live duplicates only skip the index.
DROP INDEX IF EXISTS uq_payments_mpesa_code_live;
--> statement-breakpoint
DROP INDEX IF EXISTS uq_payments_agency_mpesa_code;
--> statement-breakpoint
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM payments
    WHERE COALESCE(mpesa_code, '') <> '' AND approval_stage <> 'voided' AND split_parent_id = ''
    GROUP BY mpesa_code HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_mpesa_code_live
      ON payments(mpesa_code)
      WHERE COALESCE(mpesa_code, '') <> '' AND approval_stage <> 'voided' AND split_parent_id = '';
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM payments
    WHERE mpesa_code <> '' AND approval_stage <> 'voided' AND split_parent_id = ''
    GROUP BY agency_id, mpesa_code HAVING COUNT(*) > 1
  ) THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_agency_mpesa_code
      ON payments(agency_id, mpesa_code)
      WHERE mpesa_code <> '' AND approval_stage <> 'voided' AND split_parent_id = '';
  END IF;
END $$;
--> statement-breakpoint
-- One live row per physical unit. Skipped while duplicates still exist; the
-- app retries after each "Merge / Delete duplicate unit" clean-up.
DO $$
BEGIN
  CREATE UNIQUE INDEX IF NOT EXISTS uq_tenants_plot_unit_live
    ON tenants(plot_id, (
    regexp_replace(
      regexp_replace(
        regexp_replace(upper(unit_number), '^\s*(UNIT|HOUSE|HSE|ROOM|RM|DOOR)([\s.:#-]+|(?=[0-9]))', ''),
        '([0-9])[^A-Z0-9]+(?=[0-9])', '\1~', 'g'
      ),
      '[^A-Z0-9~]', '', 'g'
    )
    ))
    WHERE status IN ('active', 'notice', 'vacant');
EXCEPTION WHEN unique_violation THEN
  RAISE NOTICE 'Skipping uq_tenants_plot_unit_live: duplicate units still exist.';
END $$;
