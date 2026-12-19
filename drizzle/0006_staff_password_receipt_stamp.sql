-- ----------------------------------------------------------------------------
-- 0006 — Staff password self-service + configurable receipt approval stamp
--
-- Additive only. Every statement is idempotent (`IF NOT EXISTS`) so it replays
-- safely on a fresh database, a partially-upgraded one, or production that
-- already carries 0000–0005. The runtime bootstrap issues the same DDL inside
-- savepoint-guarded statements (see src/db/bootstrap.ts), so one failed
-- statement can never abort the bootstrap transaction.
-- ----------------------------------------------------------------------------

-- 1. Staff must set a private password on first sign-in ----------------------
--    A CEO issues a temporary password from /settings/team; while this flag is
--    TRUE the staff member is steered to /settings/account to replace it.
ALTER TABLE agency_users
  ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN NOT NULL DEFAULT FALSE;

-- 2. Agency-level receipt approval stamp -------------------------------------
--    FALSE (default) keeps tenant slips clean. When the agency opts in, A4 and
--    80mm receipts print `Approved by <reviewer>` under the approval trail.
ALTER TABLE agencies
  ADD COLUMN IF NOT EXISTS show_approval_stamp_on_receipts BOOLEAN NOT NULL DEFAULT FALSE;
