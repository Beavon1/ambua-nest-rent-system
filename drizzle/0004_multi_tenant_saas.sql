-- ============================================================================
-- 0004_multi_tenant_saas.sql
--
-- Sprint 5 — multi-tenant SaaS: partner agencies, 30-day trials, tokenized
-- caretaker/landlord portal links, maintenance tickets and Kenyan compliance
-- details printed on every document.
--
-- SAFE / IDEMPOTENT: every statement is additive. Nothing is renamed, dropped or
-- rewritten; existing Render PostgreSQL data keeps its rows and its ids.
--
-- Schema mapping (the spec's names → this database's names):
--   properties          → plots            (Kenyan "plot" = a property)
--   units               → tenants          (a unit is a tenancy record; the unit
--                                           label is tenants.unit_number)
--   agencies.id         → TEXT primary key (e.g. 'ambua-nest-agency'); the spec's
--                                           "id = 1" platform owner is realised as
--                                           the single row with is_platform_owner
--                                           = TRUE, seeded below.
-- ============================================================================

-- ----------------------------------------------------------------------------
-- 1. agencies — SaaS plan control, owner credentials, compliance details
-- ----------------------------------------------------------------------------
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS owner_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS owner_email TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS password_hash TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS is_platform_owner BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS subscription_ends_at TIMESTAMPTZ;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS max_units_limit INTEGER NOT NULL DEFAULT 100;
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_paybill_business_no TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS default_paybill_account_no TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS whatsapp_mode TEXT NOT NULL DEFAULT 'shared_platform';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS business_reg_no TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS kra_pin TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS contact_email TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS registered_address TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS accounting_year_end TEXT NOT NULL DEFAULT '12-31';

-- Plan vocabulary used by the app: trial | starter | pro | unlimited
-- Subscription state vocabulary: trialing | active | expired | suspended
-- (existing rows keep their current values; only the platform owner is forced.)

CREATE UNIQUE INDEX IF NOT EXISTS uq_agencies_slug ON agencies(slug);
CREATE UNIQUE INDEX IF NOT EXISTS uq_agencies_owner_email
  ON agencies(lower(owner_email)) WHERE owner_email <> '';

-- ----------------------------------------------------------------------------
-- 2. Platform owner seed — Ambua Nest Realty (Bravon Atambo / Beavon Atambo)
--    The row itself already exists from 0000; this only enriches it.
-- ----------------------------------------------------------------------------
UPDATE agencies SET
  is_platform_owner = TRUE,
  plan_tier = 'unlimited',
  subscription_status = 'active',
  max_units_limit = 100000,
  owner_name = CASE WHEN owner_name = '' OR owner_name = 'Ambua Nest Admin'
    THEN 'Beavon Atambo' ELSE owner_name END,
  owner_phone = CASE WHEN owner_phone = '' THEN '+254 722 712 935' ELSE owner_phone END,
  business_reg_no = 'BN-P7SEBWY7',
  kra_pin = 'A017460595Z',
  contact_email = 'eldorethousefinder.helpdesk@gmail.com',
  registered_address = 'Floor 001, Room 001, Langas Road, Langas, Uasin Gishu / Eldoret West, P.O. Box 30100, 30100 - Eldoret, Kenya',
  accounting_year_end = '12-31'
WHERE is_primary = TRUE
   OR slug = 'ambua-nest'
   OR id = 'ambua-nest-agency';

-- ----------------------------------------------------------------------------
-- 3. Trial invites (super admin → prospective agency)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS agency_invites (
  id TEXT PRIMARY KEY,
  invite_token TEXT NOT NULL,
  invited_agency_name TEXT NOT NULL DEFAULT '',
  invited_phone TEXT NOT NULL DEFAULT '',
  invited_email TEXT NOT NULL DEFAULT '',
  trial_days INTEGER NOT NULL DEFAULT 30,
  used_by_agency_id TEXT NOT NULL DEFAULT '',
  used_at TIMESTAMPTZ,
  expires_at TIMESTAMPTZ,
  created_by TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_invites_token ON agency_invites(invite_token);
CREATE INDEX IF NOT EXISTS idx_agency_invites_created ON agency_invites(created_at);

-- ----------------------------------------------------------------------------
-- 4. Tokenized caretaker / landlord portal links
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS portal_access_links (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  token_hash TEXT NOT NULL,
  token TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'caretaker',
  recipient_name TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL DEFAULT '',
  plot_id TEXT NOT NULL DEFAULT '',
  plot_ids_json TEXT NOT NULL DEFAULT '[]',
  permissions_json TEXT NOT NULL DEFAULT '{}',
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  last_accessed_at TIMESTAMPTZ,
  access_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE portal_access_links ADD COLUMN IF NOT EXISTS token TEXT NOT NULL DEFAULT '';

CREATE UNIQUE INDEX IF NOT EXISTS uq_portal_links_token ON portal_access_links(token_hash);
CREATE INDEX IF NOT EXISTS idx_portal_links_agency ON portal_access_links(agency_id);
CREATE INDEX IF NOT EXISTS idx_portal_links_plot ON portal_access_links(plot_id);
CREATE INDEX IF NOT EXISTS idx_portal_links_role ON portal_access_links(role);

-- ----------------------------------------------------------------------------
-- 5. Maintenance requests (raised from a portal link or the admin UI)
-- ----------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS maintenance_requests (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  plot_id TEXT NOT NULL DEFAULT '',
  tenant_id TEXT NOT NULL DEFAULT '',
  unit_number TEXT NOT NULL DEFAULT '',
  reported_by_link_id TEXT NOT NULL DEFAULT '',
  reported_by_name TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  priority TEXT NOT NULL DEFAULT 'medium',
  status TEXT NOT NULL DEFAULT 'open',
  resolved_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_maintenance_agency ON maintenance_requests(agency_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_plot ON maintenance_requests(plot_id);
CREATE INDEX IF NOT EXISTS idx_maintenance_status ON maintenance_requests(status);
CREATE INDEX IF NOT EXISTS idx_maintenance_created ON maintenance_requests(created_at);

-- ----------------------------------------------------------------------------
-- 6. Tenant scoping on every financial table (all rows → the platform agency)
--
--    These columns already exist on a database created by 0000; the guards make
--    the statement safe on any older/partial database and guarantee that a
--    legacy row is never NULL-scoped (which would make it visible to nobody).
-- ----------------------------------------------------------------------------
ALTER TABLE plots              ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';
ALTER TABLE tenants            ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';
ALTER TABLE payments           ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';
ALTER TABLE eviction_notices   ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';
ALTER TABLE water_reminders    ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';
ALTER TABLE whatsapp_messages  ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';
ALTER TABLE audit_logs         ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency';

CREATE INDEX IF NOT EXISTS idx_plots_agency_id ON plots(agency_id);
CREATE INDEX IF NOT EXISTS idx_tenants_agency_id ON tenants(agency_id);
CREATE INDEX IF NOT EXISTS idx_payments_agency_id ON payments(agency_id);
CREATE INDEX IF NOT EXISTS idx_eviction_notices_agency ON eviction_notices(agency_id);
CREATE INDEX IF NOT EXISTS idx_water_reminders_agency ON water_reminders(agency_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_messages_agency ON whatsapp_messages(agency_id);
CREATE INDEX IF NOT EXISTS idx_audit_logs_agency_id ON audit_logs(agency_id);

-- ----------------------------------------------------------------------------
-- 7. Verification queries (run manually after applying)
--
--   SELECT id, name, is_platform_owner, plan_tier, subscription_status,
--          business_reg_no, kra_pin, accounting_year_end
--     FROM agencies WHERE is_platform_owner = TRUE;
--
--   SELECT role, count(*) FROM portal_access_links GROUP BY role;
--   SELECT status, count(*) FROM maintenance_requests GROUP BY status;
--   SELECT count(*) FROM plots WHERE agency_id IS NULL OR agency_id = '';
--     -- must be 0
-- ----------------------------------------------------------------------------
