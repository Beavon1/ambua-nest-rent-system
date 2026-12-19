-- ---------------------------------------------------------------------------
-- Sprint 4: configurable Water Paybill (business number + account number).
--
-- Idempotent and non-destructive: `ADD COLUMN IF NOT EXISTS` only, with
-- defaults, so existing rows (and the rent ledger / 5% commission) are
-- untouched. Safe to run on a live database.
--
-- NAMING NOTE: the brief refers to the `properties` table. This database models
-- a property as a `plots` row (BENOM CHINESE, Benom Kokwas, Benom Langas /
-- Kisumu Ndogo) and a unit as `tenants.unit_number`, so the two water Paybill
-- columns live on `plots`. The API exposes both `/api/plots/[id]` (real handler)
-- and `/api/properties/[id]` (alias) so either URL works.
--
-- NOTE: the application also reconciles this schema on boot through
--       src/db/bootstrap.ts (the same statements). Running this file manually is
--       optional and equivalent.
-- ---------------------------------------------------------------------------

-- 1. Property-level Water Paybill settings -----------------------------------
ALTER TABLE plots
  ADD COLUMN IF NOT EXISTS water_paybill_business_no VARCHAR(50) NOT NULL DEFAULT '';
ALTER TABLE plots
  ADD COLUMN IF NOT EXISTS water_paybill_account_no VARCHAR(100) NOT NULL DEFAULT '';

COMMENT ON COLUMN plots.water_paybill_business_no IS
  'M-Pesa Paybill business number tenants pay water into (e.g. ELDOWAS). Blank = fall back to the agency Paybill.';
COMMENT ON COLUMN plots.water_paybill_account_no IS
  'Default water account number for the property. Blank = fall back to the tenant unit number.';

-- 2. Unit-level override ------------------------------------------------------
ALTER TABLE tenants
  ADD COLUMN IF NOT EXISTS water_account_no VARCHAR(100) NOT NULL DEFAULT '';

COMMENT ON COLUMN tenants.water_account_no IS
  'Optional per-unit water account (own meter / own water-company account). Blank = use plots.water_paybill_account_no.';

-- 3. Lookup index for tenants that carry their own account -------------------
-- Partial index: only rows with an override are indexed, so the default
-- (blank) case costs nothing.
CREATE INDEX IF NOT EXISTS idx_tenants_water_account_no
  ON tenants(agency_id, water_account_no)
  WHERE water_account_no <> '';

-- 4. Backfill ---------------------------------------------------------------
-- None required: both property columns default to '' (agency Paybill / unit
-- number fallback) and the unit override defaults to '' (inherit). No existing
-- value is rewritten, so water reminders already sent keep their wording.
