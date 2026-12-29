-- 0032 — Multi-agency three-party maintenance & vendor dispatch.
--
-- Additive and replayable. Runtime mirror: src/db/vendor-dispatch-ddl.ts
-- (startup bootstrap + targeted lazy repair in src/db/bootstrap.ts).
--
-- What changes
--   * `vendors`                      — one fundi directory per workspace, mixing
--                                      agency-wide fundis (landlord_id = '') and a
--                                      landlord's own preferred fundi (landlord_id
--                                      = the landlord's canonical phone key).
--   * `agencies`                     — workspace defaults:
--                                      default_rent_collection_mode,
--                                      default_repair_settlement_mode,
--                                      auto_approve_repair_limit_kes.
--   * `plots`                        — nullable per-property overrides of the same
--                                      settings plus default_vendor_id and
--                                      auto_dispatch_assigned_vendor.
--   * `maintenance_requests`         — vendor/cost/dispatch stamps,
--                                      landlord_approval_status and the
--                                      snapshotted settlement_mode.
--
-- Guardrails
--   * No existing M-Pesa Till 9597373, 5%–6% commission, viewing/commitment-fee
--     or receipt column is altered. The legacy `collection_mode` columns are
--     only read (once, for the backfill below).
--   * A ticket's `settlement_mode` is snapshotted when it is created and can
--     only change through an explicit admin action.
--   * Every constraint addition is guarded on conname + conrelid so a replay
--     can never raise 42710 inside the boot transaction.

-- ---------------------------------------------------------------------------
-- 1. Vendors / fundis directory
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS vendors (
  id TEXT PRIMARY KEY,
  workspace_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  landlord_id TEXT NOT NULL DEFAULT '',
  landlord_name TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  trade TEXT NOT NULL DEFAULT 'general',
  phone TEXT NOT NULL DEFAULT '',
  area TEXT NOT NULL DEFAULT '',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE vendors ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS landlord_id TEXT NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS landlord_name TEXT NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS trade TEXT NOT NULL DEFAULT 'general';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS area TEXT NOT NULL DEFAULT '';
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE vendors ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_vendors_workspace_active ON vendors(workspace_id, is_active);
CREATE INDEX IF NOT EXISTS idx_vendors_workspace_landlord ON vendors(workspace_id, landlord_id);
CREATE INDEX IF NOT EXISTS idx_vendors_workspace_trade ON vendors(workspace_id, trade);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_vendors_trade'
      AND conrelid = to_regclass('public.vendors')
  ) THEN
    ALTER TABLE vendors
      ADD CONSTRAINT chk_vendors_trade
      CHECK (trade IN ('plumbing', 'electrical', 'carpentry', 'painting', 'general'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 2. Workspace defaults (an `agencies` row IS a workspace)
-- ---------------------------------------------------------------------------
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_rent_collection_mode TEXT;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_repair_settlement_mode TEXT NOT NULL DEFAULT 'landlord_direct';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS auto_approve_repair_limit_kes NUMERIC(12,2) NOT NULL DEFAULT 0;

-- Adopt the legacy rent-flow default once, so no live workspace is silently
-- flipped to a different collection model by this migration.
UPDATE agencies
   SET default_rent_collection_mode = CASE
         WHEN collection_mode_default = 'direct_to_landlord' THEN 'direct_to_landlord'
         ELSE 'agency_collected'
       END
 WHERE default_rent_collection_mode IS NULL OR default_rent_collection_mode = '';

ALTER TABLE agencies ALTER COLUMN default_rent_collection_mode SET DEFAULT 'direct_to_landlord';
ALTER TABLE agencies ALTER COLUMN default_rent_collection_mode SET NOT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_agencies_rent_collection_mode'
      AND conrelid = to_regclass('public.agencies')
  ) THEN
    ALTER TABLE agencies
      ADD CONSTRAINT chk_agencies_rent_collection_mode
      CHECK (default_rent_collection_mode IN ('direct_to_landlord', 'agency_collected'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_agencies_repair_settlement_mode'
      AND conrelid = to_regclass('public.agencies')
  ) THEN
    ALTER TABLE agencies
      ADD CONSTRAINT chk_agencies_repair_settlement_mode
      CHECK (default_repair_settlement_mode IN ('landlord_direct', 'deduct_from_remittance', 'agency_advance'));
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 3. Per-property overrides (NULL = follow the workspace default)
-- ---------------------------------------------------------------------------
ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_collection_mode TEXT;
ALTER TABLE plots ADD COLUMN IF NOT EXISTS repair_settlement_mode TEXT;
ALTER TABLE plots ADD COLUMN IF NOT EXISTS auto_approve_repair_limit_kes NUMERIC(12,2);
ALTER TABLE plots ADD COLUMN IF NOT EXISTS default_vendor_id TEXT;
ALTER TABLE plots ADD COLUMN IF NOT EXISTS auto_dispatch_assigned_vendor BOOLEAN NOT NULL DEFAULT TRUE;

-- Adopt an explicit legacy per-property override once.
UPDATE plots
   SET rent_collection_mode = CASE
         WHEN collection_mode = 'direct_to_landlord' THEN 'direct_to_landlord'
         ELSE 'agency_collected'
       END
 WHERE rent_collection_mode IS NULL
   AND collection_mode IN ('direct_to_landlord', 'agency_collected_remit', 'agency_collected');

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_plots_default_vendor'
      AND conrelid = to_regclass('public.plots')
  ) THEN
    ALTER TABLE plots
      ADD CONSTRAINT fk_plots_default_vendor
      FOREIGN KEY (default_vendor_id) REFERENCES vendors(id) ON DELETE SET NULL;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_plots_rent_collection_mode'
      AND conrelid = to_regclass('public.plots')
  ) THEN
    ALTER TABLE plots
      ADD CONSTRAINT chk_plots_rent_collection_mode
      CHECK (rent_collection_mode IS NULL OR rent_collection_mode IN ('direct_to_landlord', 'agency_collected'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_plots_repair_settlement_mode'
      AND conrelid = to_regclass('public.plots')
  ) THEN
    ALTER TABLE plots
      ADD CONSTRAINT chk_plots_repair_settlement_mode
      CHECK (repair_settlement_mode IS NULL OR repair_settlement_mode IN ('landlord_direct', 'deduct_from_remittance', 'agency_advance'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_plots_auto_approve_repair_limit'
      AND conrelid = to_regclass('public.plots')
  ) THEN
    ALTER TABLE plots
      ADD CONSTRAINT chk_plots_auto_approve_repair_limit
      CHECK (auto_approve_repair_limit_kes IS NULL OR auto_approve_repair_limit_kes >= 0);
  END IF;
END $$;

-- ---------------------------------------------------------------------------
-- 4. Three-party dispatch state on maintenance tickets
-- ---------------------------------------------------------------------------
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS vendor_id TEXT;
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS estimated_cost_kes NUMERIC(12,2);
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS actual_cost_kes NUMERIC(12,2);
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS agent_notified_at TIMESTAMPTZ;
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS landlord_notified_at TIMESTAMPTZ;
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS vendor_dispatched_at TIMESTAMPTZ;
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS landlord_approval_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS settlement_mode TEXT NOT NULL DEFAULT 'landlord_direct';

CREATE INDEX IF NOT EXISTS idx_maintenance_vendor ON maintenance_requests(vendor_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_landlord_approval ON maintenance_requests(landlord_approval_status);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'fk_maintenance_vendor'
      AND conrelid = to_regclass('public.maintenance_requests')
  ) THEN
    ALTER TABLE maintenance_requests
      ADD CONSTRAINT fk_maintenance_vendor
      FOREIGN KEY (vendor_id) REFERENCES vendors(id) ON DELETE SET NULL;
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_maintenance_landlord_approval_status'
      AND conrelid = to_regclass('public.maintenance_requests')
  ) THEN
    ALTER TABLE maintenance_requests
      ADD CONSTRAINT chk_maintenance_landlord_approval_status
      CHECK (landlord_approval_status IN ('pending', 'approved', 'auto_approved_under_limit', 'landlord_self_handling'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_maintenance_settlement_mode'
      AND conrelid = to_regclass('public.maintenance_requests')
  ) THEN
    ALTER TABLE maintenance_requests
      ADD CONSTRAINT chk_maintenance_settlement_mode
      CHECK (settlement_mode IN ('landlord_direct', 'deduct_from_remittance', 'agency_advance'));
  END IF;
END $$;
