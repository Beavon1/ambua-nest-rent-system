-- ---------------------------------------------------------------------------
-- Sprint 3: eviction / notice-to-vacate register, water billing & arrears.
--
-- Idempotent and non-destructive: safe on a live database with data in it.
-- No table is dropped, no column is renamed, nothing is deleted.
--
-- NAMING NOTE (schema mapping)
--   The specification talks about `properties` and `units`. In this system a
--   property is `plots` (BENOM CHINESE, Benom Kokwas, Benom Langas/Kisumu Ndogo)
--   and a unit is the string `tenants.unit_number` — there is no `units` table.
--   So `property_id` → `plot_id` (FK to plots) and the unit is snapshotted into
--   `unit_number` at issue time, because a notice is evidence and must not
--   change if the tenant later moves unit.
--
-- NOTE: the application also reconciles this schema on boot through
--       src/db/bootstrap.ts (the same statements). Running this file manually is
--       optional and equivalent.
-- ---------------------------------------------------------------------------

-- 1. Eviction / notice-to-vacate register ------------------------------------
CREATE TABLE IF NOT EXISTS eviction_notices (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  -- Human-quotable reference, e.g. ANR/NTV/2026-001
  notice_ref TEXT NOT NULL,
  tenant_id TEXT NOT NULL,
  plot_id TEXT NOT NULL,
  unit_number TEXT NOT NULL DEFAULT '',
  breach_category TEXT NOT NULL DEFAULT 'non_payment',
  breach_details TEXT NOT NULL DEFAULT '',
  notice_days INTEGER NOT NULL DEFAULT 30,
  issue_date DATE NOT NULL,
  vacate_date DATE NOT NULL,
  arrears_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0,
  water_arrears_snapshot NUMERIC(12,2) NOT NULL DEFAULT 0,
  -- whatsapp | copied | printed
  delivery_channel TEXT NOT NULL DEFAULT 'whatsapp',
  whatsapp_message_id TEXT NOT NULL DEFAULT '',
  -- draft | sent | remedied | vacated | escalated
  status TEXT NOT NULL DEFAULT 'draft',
  notice_body TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ,
  remedied_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Constraints are added in a guard so re-running this file is a no-op.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_eviction_notices_agency' AND conrelid = to_regclass('public.eviction_notices')
  ) THEN
    ALTER TABLE eviction_notices
      ADD CONSTRAINT fk_eviction_notices_agency
      FOREIGN KEY (agency_id) REFERENCES agencies(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_eviction_notices_tenant' AND conrelid = to_regclass('public.eviction_notices')
  ) THEN
    ALTER TABLE eviction_notices
      ADD CONSTRAINT fk_eviction_notices_tenant
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_eviction_notices_plot' AND conrelid = to_regclass('public.eviction_notices')
  ) THEN
    ALTER TABLE eviction_notices
      ADD CONSTRAINT fk_eviction_notices_plot
      FOREIGN KEY (plot_id) REFERENCES plots(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'chk_eviction_notice_days' AND conrelid = to_regclass('public.eviction_notices')
  ) THEN
    ALTER TABLE eviction_notices
      ADD CONSTRAINT chk_eviction_notice_days
      CHECK (notice_days BETWEEN 0 AND 365);
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS uq_eviction_notices_agency_ref
  ON eviction_notices(agency_id, notice_ref);
CREATE INDEX IF NOT EXISTS idx_eviction_notices_tenant
  ON eviction_notices(tenant_id);
CREATE INDEX IF NOT EXISTS idx_eviction_notices_status
  ON eviction_notices(status);
CREATE INDEX IF NOT EXISTS idx_eviction_notices_agency
  ON eviction_notices(agency_id);
CREATE INDEX IF NOT EXISTS idx_eviction_notices_plot
  ON eviction_notices(plot_id);
CREATE INDEX IF NOT EXISTS idx_eviction_notices_created
  ON eviction_notices(created_at);

-- 2. Water account on the tenant ---------------------------------------------
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS water_arrears NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS current_water_bill NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS water_billing_month TEXT NOT NULL DEFAULT '';

CREATE INDEX IF NOT EXISTS idx_tenants_water_arrears ON tenants(water_arrears);

-- 3. Water reminder log -------------------------------------------------------
CREATE TABLE IF NOT EXISTS water_reminders (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  tenant_id TEXT NOT NULL,
  plot_id TEXT NOT NULL,
  unit_number TEXT NOT NULL DEFAULT '',
  -- new_bill | unsettled_arrears
  reminder_type TEXT NOT NULL DEFAULT 'new_bill',
  billing_month TEXT NOT NULL DEFAULT '',
  current_bill_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  arrears_amount NUMERIC(12,2) NOT NULL DEFAULT 0,
  total_water_due NUMERIC(12,2) NOT NULL DEFAULT 0,
  -- whatsapp | copied
  delivery_channel TEXT NOT NULL DEFAULT 'whatsapp',
  whatsapp_message_id TEXT NOT NULL DEFAULT '',
  message_body TEXT NOT NULL DEFAULT '',
  -- sent | settled
  status TEXT NOT NULL DEFAULT 'sent',
  sent_at TIMESTAMPTZ,
  settled_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_water_reminders_agency' AND conrelid = to_regclass('public.water_reminders')
  ) THEN
    ALTER TABLE water_reminders
      ADD CONSTRAINT fk_water_reminders_agency
      FOREIGN KEY (agency_id) REFERENCES agencies(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_water_reminders_tenant' AND conrelid = to_regclass('public.water_reminders')
  ) THEN
    ALTER TABLE water_reminders
      ADD CONSTRAINT fk_water_reminders_tenant
      FOREIGN KEY (tenant_id) REFERENCES tenants(id) ON DELETE CASCADE;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint WHERE conname = 'fk_water_reminders_plot' AND conrelid = to_regclass('public.water_reminders')
  ) THEN
    ALTER TABLE water_reminders
      ADD CONSTRAINT fk_water_reminders_plot
      FOREIGN KEY (plot_id) REFERENCES plots(id) ON DELETE CASCADE;
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_water_reminders_tenant
  ON water_reminders(tenant_id);
CREATE INDEX IF NOT EXISTS idx_water_reminders_agency
  ON water_reminders(agency_id);
CREATE INDEX IF NOT EXISTS idx_water_reminders_plot
  ON water_reminders(plot_id);
CREATE INDEX IF NOT EXISTS idx_water_reminders_status
  ON water_reminders(status);
CREATE INDEX IF NOT EXISTS idx_water_reminders_created
  ON water_reminders(created_at);

-- 4. Backfill ---------------------------------------------------------------
-- Nothing to backfill: the water columns default to 0 (no water billed yet) and
-- both new tables start empty. Existing tenants keep their rent ledger untouched,
-- so the 5% commission maths is unaffected.
