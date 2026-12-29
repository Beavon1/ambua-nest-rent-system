/**
 * Vendor-dispatch DDL (migration 0032).
 *
 * Mirrors drizzle/0032_vendor_dispatch.sql exactly. Executed by the startup
 * bootstrap transaction and by the targeted lazy repair
 * (`ensureVendorDispatchSchema`) so a cold start can never miss these columns
 * or the `vendors` directory.
 *
 * Additive + idempotent only:
 *  - every CREATE is IF NOT EXISTS,
 *  - every added column is ADD COLUMN IF NOT EXISTS,
 *  - every constraint addition sits inside a pg_constraint guard that filters
 *    on BOTH conname and conrelid (see scripts/check-ddl-idempotency.mjs),
 *  - every backfill only touches rows that have not been set yet.
 *
 * Existing commission, M-Pesa Till 9597373, viewing/commitment-fee and receipt
 * logic is untouched: the only pre-existing column written here is the legacy
 * `collection_mode` mirror, and it is written only where it is still empty.
 */
export const VENDOR_DISPATCH_DDL: readonly string[] = [
  // -------------------------------------------------------------------------
  // 1. Vendors / fundis directory (one per workspace).
  // -------------------------------------------------------------------------
  `CREATE TABLE IF NOT EXISTS vendors (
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
  )`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS workspace_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS landlord_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS landlord_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS trade TEXT NOT NULL DEFAULT 'general'`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS area TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS is_active BOOLEAN NOT NULL DEFAULT TRUE`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `ALTER TABLE vendors ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `CREATE INDEX IF NOT EXISTS idx_vendors_workspace_active ON vendors(workspace_id, is_active)`,
  `CREATE INDEX IF NOT EXISTS idx_vendors_workspace_landlord ON vendors(workspace_id, landlord_id)`,
  `CREATE INDEX IF NOT EXISTS idx_vendors_workspace_trade ON vendors(workspace_id, trade)`,
  `DO $$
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
  END $$`,

  // -------------------------------------------------------------------------
  // 2. Workspace defaults on agencies (= workspaces in this database).
  // -------------------------------------------------------------------------
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_rent_collection_mode TEXT`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_repair_settlement_mode TEXT NOT NULL DEFAULT 'landlord_direct'`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS auto_approve_repair_limit_kes NUMERIC(12,2) NOT NULL DEFAULT 0`,
  // Existing agencies already declared their rent flow through the legacy
  // column; adopt it once so a deploy never silently flips a live workspace.
  `UPDATE agencies
     SET default_rent_collection_mode = CASE
           WHEN collection_mode_default = 'direct_to_landlord' THEN 'direct_to_landlord'
           ELSE 'agency_collected'
         END
     WHERE default_rent_collection_mode IS NULL OR default_rent_collection_mode = ''`,
  `ALTER TABLE agencies ALTER COLUMN default_rent_collection_mode SET DEFAULT 'direct_to_landlord'`,
  `ALTER TABLE agencies ALTER COLUMN default_rent_collection_mode SET NOT NULL`,
  `DO $$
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
  END $$`,
  `DO $$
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
  END $$`,

  // -------------------------------------------------------------------------
  // 3. Per-property overrides (NULL = follow the workspace default).
  // -------------------------------------------------------------------------
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_collection_mode TEXT`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS repair_settlement_mode TEXT`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS auto_approve_repair_limit_kes NUMERIC(12,2)`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS default_vendor_id TEXT`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS auto_dispatch_assigned_vendor BOOLEAN NOT NULL DEFAULT TRUE`,
  // Adopt the legacy override once — but only where the property actually
  // disagreed with its workspace default. A property that simply inherited the
  // default stays NULL so it keeps following the workspace when that default
  // later changes.
  `UPDATE plots p
      SET rent_collection_mode = CASE
            WHEN p.collection_mode = 'direct_to_landlord' THEN 'direct_to_landlord'
            ELSE 'agency_collected'
          END
     FROM agencies a
    WHERE p.agency_id = a.id
      AND p.rent_collection_mode IS NULL
      AND p.collection_mode IN ('direct_to_landlord', 'agency_collected_remit', 'agency_collected')
      AND p.collection_mode IS DISTINCT FROM a.collection_mode_default`,
  `DO $$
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
  END $$`,
  `DO $$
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
  END $$`,
  `DO $$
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
  END $$`,
  `DO $$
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
  END $$`,

  // -------------------------------------------------------------------------
  // 4. Three-party dispatch state on maintenance tickets.
  // -------------------------------------------------------------------------
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS vendor_id TEXT`,
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS estimated_cost_kes NUMERIC(12,2)`,
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS actual_cost_kes NUMERIC(12,2)`,
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS agent_notified_at TIMESTAMPTZ`,
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS landlord_notified_at TIMESTAMPTZ`,
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS vendor_dispatched_at TIMESTAMPTZ`,
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS landlord_approval_status TEXT NOT NULL DEFAULT 'pending'`,
  // Existing tickets default to landlord-direct: an information-only record
  // that can never deduct money the landlord has not agreed to.
  `ALTER TABLE maintenance_requests ADD COLUMN IF NOT EXISTS settlement_mode TEXT NOT NULL DEFAULT 'landlord_direct'`,
  `CREATE INDEX IF NOT EXISTS idx_maintenance_vendor ON maintenance_requests(vendor_id)`,
  `CREATE INDEX IF NOT EXISTS idx_maintenance_landlord_approval ON maintenance_requests(landlord_approval_status)`,
  `DO $$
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
  END $$`,
  `DO $$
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
  END $$`,
  `DO $$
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
  END $$`,
];

/** Returns the missing object names (empty array = schema is complete). */
export const VENDOR_DISPATCH_SCHEMA_PROBE = `
  SELECT array_remove(ARRAY[
    CASE WHEN to_regclass('public.vendors') IS NULL THEN 'vendors' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'default_rent_collection_mode'
    ) THEN 'agencies.default_rent_collection_mode' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'default_repair_settlement_mode'
    ) THEN 'agencies.default_repair_settlement_mode' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'auto_approve_repair_limit_kes'
    ) THEN 'agencies.auto_approve_repair_limit_kes' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plots'
        AND column_name = 'rent_collection_mode'
    ) THEN 'plots.rent_collection_mode' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plots'
        AND column_name = 'repair_settlement_mode'
    ) THEN 'plots.repair_settlement_mode' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plots'
        AND column_name = 'default_vendor_id'
    ) THEN 'plots.default_vendor_id' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plots'
        AND column_name = 'auto_dispatch_assigned_vendor'
    ) THEN 'plots.auto_dispatch_assigned_vendor' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'maintenance_requests'
        AND column_name = 'settlement_mode'
    ) THEN 'maintenance_requests.settlement_mode' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'maintenance_requests'
        AND column_name = 'landlord_approval_status'
    ) THEN 'maintenance_requests.landlord_approval_status' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'maintenance_requests'
        AND column_name = 'vendor_id'
    ) THEN 'maintenance_requests.vendor_id' END
  ]) AS missing
`;
