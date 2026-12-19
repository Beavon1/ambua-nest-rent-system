-- ----------------------------------------------------------------------------
-- 0005 — Multi-staff office accounts + Maker-Checker approval queue
--
-- Additive only. Every statement is idempotent (`IF NOT EXISTS`) so it can run
-- on a fresh database, a partially-upgraded one, or the production database
-- that already carries 0000–0004. The runtime bootstrap applies the same DDL
-- inside savepoint-guarded statements (see src/db/bootstrap.ts).
-- ----------------------------------------------------------------------------

-- 1. Office staff logins ------------------------------------------------------
CREATE TABLE IF NOT EXISTS agency_users (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  email TEXT NOT NULL,
  full_name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT 'field_agent',              -- agency_owner | office_manager | field_agent
  password_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',                 -- active | suspended
  created_by_user_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  last_login_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS idx_agency_users_email ON agency_users(email);
CREATE INDEX IF NOT EXISTS idx_agency_users_agency ON agency_users(agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_users_role ON agency_users(role);

-- 2. Maker-Checker staging register ------------------------------------------
CREATE TABLE IF NOT EXISTS pending_approvals (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  kind TEXT NOT NULL,                                    -- tenant | payment | plot | adjustment | eviction
  status TEXT NOT NULL DEFAULT 'pending_approval',       -- pending_approval | approved | rejected
  summary TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}',
  source TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  plot_id TEXT NOT NULL DEFAULT '',
  tenant_id TEXT NOT NULL DEFAULT '',
  submitted_by_user_id TEXT NOT NULL DEFAULT '',
  submitted_by_name TEXT NOT NULL DEFAULT '',
  reviewed_by_user_id TEXT NOT NULL DEFAULT '',
  reviewed_by_name TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  applied_entity_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_agency ON pending_approvals(agency_id);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_status ON pending_approvals(status);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_kind ON pending_approvals(kind);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_submitter ON pending_approvals(submitted_by_user_id);
CREATE INDEX IF NOT EXISTS idx_pending_approvals_created ON pending_approvals(created_at);
-- `source` was added with the M-Pesa paste capture; guarded for older copies.
ALTER TABLE pending_approvals ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT '';

-- 3. Session → staff user binding --------------------------------------------
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE auth_sessions ADD COLUMN IF NOT EXISTS staff_role TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_auth_sessions_user ON auth_sessions(user_id);

-- 4. Per-plot optional field-agent restriction -------------------------------
ALTER TABLE plots ADD COLUMN IF NOT EXISTS restricted_agent_ids TEXT NOT NULL DEFAULT '';

-- 5. Maker-Checker stamps on the two ledger tables ---------------------------
ALTER TABLE tenants  ADD COLUMN IF NOT EXISTS created_by_user_id  TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants  ADD COLUMN IF NOT EXISTS created_by_name     TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants  ADD COLUMN IF NOT EXISTS approved_by_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants  ADD COLUMN IF NOT EXISTS approved_by_name    TEXT NOT NULL DEFAULT '';
ALTER TABLE tenants  ADD COLUMN IF NOT EXISTS approval_status     TEXT NOT NULL DEFAULT 'approved';

ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_by_user_id  TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS created_by_name     TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approved_by_user_id TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approved_by_name    TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_status     TEXT NOT NULL DEFAULT 'approved';

-- 6. Verification ------------------------------------------------------------
--   SELECT role, status, count(*) FROM agency_users GROUP BY role, status;
--   SELECT kind, status, count(*) FROM pending_approvals GROUP BY kind, status;
--   SELECT count(*) FROM pending_approvals WHERE agency_id IS NULL OR agency_id = '';  -- must be 0
--   SELECT count(*) FROM tenants  WHERE approval_status NOT IN ('approved','pending_approval','rejected'); -- must be 0
