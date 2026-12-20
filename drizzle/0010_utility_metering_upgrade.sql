-- ---------------------------------------------------------------------------
-- 0010 — Utility metering upgrade: shared prepaid token splits, KPLC token
--        logs, destination-aware M-Pesa proofs and canonical power mode names.
--
-- Additive and idempotent: every statement is safe to replay, which is what
-- lets `npm run check:ddl` and the Render boot transaction both pass.
-- ---------------------------------------------------------------------------

-- ---- Canonical power mode vocabulary -------------------------------------
-- Legacy values map onto the four supported modes:
--   prepaid_token        -> individual_token
--   postpaid_individual  -> individual_postpaid
--   postpaid_shared_split-> shared_postpaid_split
-- (shared_token_split is new in this migration.)
ALTER TABLE "plots" ALTER COLUMN "power_mode" SET DEFAULT 'individual_postpaid';
ALTER TABLE "tenants" ALTER COLUMN "power_mode_override" SET DEFAULT '';

UPDATE "plots" SET "power_mode" = 'individual_token'
  WHERE "power_mode" = 'prepaid_token';
UPDATE "plots" SET "power_mode" = 'individual_postpaid'
  WHERE "power_mode" = 'postpaid_individual';
UPDATE "plots" SET "power_mode" = 'shared_postpaid_split'
  WHERE "power_mode" = 'postpaid_shared_split';

UPDATE "tenants" SET "power_mode_override" = 'individual_token'
  WHERE "power_mode_override" = 'prepaid_token';
UPDATE "tenants" SET "power_mode_override" = 'individual_postpaid'
  WHERE "power_mode_override" = 'postpaid_individual';
UPDATE "tenants" SET "power_mode_override" = 'shared_postpaid_split'
  WHERE "power_mode_override" = 'postpaid_shared_split';

UPDATE "utility_unit_bills" SET "mode" = 'individual_token'
  WHERE "mode" = 'prepaid_token';
UPDATE "utility_unit_bills" SET "mode" = 'individual_postpaid'
  WHERE "mode" = 'postpaid_individual';
UPDATE "utility_unit_bills" SET "mode" = 'shared_postpaid_split'
  WHERE "mode" = 'postpaid_shared_split';

UPDATE "utility_bill_periods" SET "mode" = 'shared_postpaid_split'
  WHERE "mode" = 'postpaid_shared_split';

-- ---- Shared prepaid token meter on the period capture --------------------
-- The period's total token spend lives in master_total; these two columns keep
-- the meter reference notes and the kWh those tokens bought.
ALTER TABLE "utility_bill_periods" ADD COLUMN IF NOT EXISTS "token_ref" TEXT NOT NULL DEFAULT '';
ALTER TABLE "utility_bill_periods" ADD COLUMN IF NOT EXISTS "token_units" NUMERIC(14,3) NOT NULL DEFAULT 0;

-- ---- Per-unit token detail + proof destination label --------------------
ALTER TABLE "utility_unit_bills" ADD COLUMN IF NOT EXISTS "token_no" TEXT NOT NULL DEFAULT '';
ALTER TABLE "utility_unit_bills" ADD COLUMN IF NOT EXISTS "token_units" NUMERIC(14,3) NOT NULL DEFAULT 0;
ALTER TABLE "utility_unit_bills" ADD COLUMN IF NOT EXISTS "destination_label" TEXT NOT NULL DEFAULT '';

-- ---- M-Pesa proofs: destination name + KPLC token/units -----------------
ALTER TABLE "utility_payment_proofs" ADD COLUMN IF NOT EXISTS "destination_label" TEXT NOT NULL DEFAULT '';
ALTER TABLE "utility_payment_proofs" ADD COLUMN IF NOT EXISTS "token_no" TEXT NOT NULL DEFAULT '';
ALTER TABLE "utility_payment_proofs" ADD COLUMN IF NOT EXISTS "token_units" NUMERIC(14,3) NOT NULL DEFAULT 0;

-- ---- KPLC prepaid token purchase log ------------------------------------
-- A token log is a reference: it records what was bought and the kWh it bought,
-- and never creates a charge on its own. `tenant_id = ''` means the plot's
-- shared token meter.
CREATE TABLE IF NOT EXISTS "utility_token_logs" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  "plot_id" TEXT NOT NULL,
  "tenant_id" TEXT NOT NULL DEFAULT '',
  "mode" TEXT NOT NULL DEFAULT 'individual_token',
  "meter_no" TEXT NOT NULL DEFAULT '',
  "token_no" TEXT NOT NULL DEFAULT '',
  "amount" NUMERIC(12,2) NOT NULL DEFAULT 0,
  "units_kwh" NUMERIC(14,3) NOT NULL DEFAULT 0,
  "billing_period" TEXT NOT NULL DEFAULT '',
  "purchased_at" TEXT NOT NULL DEFAULT '',
  "notes" TEXT NOT NULL DEFAULT '',
  "created_by" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Duplicate-token guard: the same 20-digit token can never be logged twice in
-- one workspace (tokens are unique per purchase, nationally).
CREATE UNIQUE INDEX IF NOT EXISTS "uq_utility_token_log"
  ON "utility_token_logs"("agency_id", "token_no") WHERE "token_no" <> '';
CREATE INDEX IF NOT EXISTS "idx_utility_token_logs_plot"
  ON "utility_token_logs"("plot_id", "billing_period");
CREATE INDEX IF NOT EXISTS "idx_utility_token_logs_tenant"
  ON "utility_token_logs"("tenant_id");
