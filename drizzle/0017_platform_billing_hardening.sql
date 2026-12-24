-- ---------------------------------------------------------------------------
-- 0017 — Platform billing hardening & lifecycle (Till 9597373, Beavon Atambo).
--
-- Builds on 0016_platform_billing.sql. Additive & replayable: every CREATE and
-- ALTER below uses IF NOT EXISTS, and the same DDL is mirrored by the
-- boot-time bootstrap (`src/db/bootstrap.ts`) and `src/db/schema.ts`.
--
--   1. Webhook verification / observability on `mpesa_callbacks`:
--      rejected, verification_status, rejection_reason, https_valid,
--      request_method, raw_body_sha256, schema_valid. Spoofed, insecure or
--      malformed requests are logged as evidence but NEVER settle an invoice.
--   2. STK timeout policy on `payment_intents`: `timed_out_at` + indexed
--      `(status, expires_at)` for scheduled/lazy sweeps that mark stale
--      intents EXPIRED or TIMED_OUT (late valid callbacks still settle).
--   3. Monthly recurring invoices on `agency_invoices`: billing-period
--      uniqueness, grace period + reminder bookkeeping, auto_generated flag.
--   4. Reconciliation audit trail: explicit matched_by / matched_at /
--      reconciliation_note columns on `mpesa_transactions`, reversal fields,
--      and the immutable append-only `reconciliation_audit_log` (UNMATCH /
--      REVERSAL only with an audit reason).
--   5. Feature entitlements tied to `agency_invoices.status = 'PAID'`:
--      `agency_entitlements` (listing boosts, extra caretaker seats),
--      `agency_feature_usage` and idempotent `billing_reminders`.
-- ---------------------------------------------------------------------------

ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "rejected" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "verification_status" TEXT NOT NULL DEFAULT 'verified';
ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "rejection_reason" TEXT NOT NULL DEFAULT '';
ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "https_valid" BOOLEAN NOT NULL DEFAULT TRUE;
ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "request_method" TEXT NOT NULL DEFAULT 'POST';
ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "raw_body_sha256" TEXT NOT NULL DEFAULT '';
ALTER TABLE "mpesa_callbacks" ADD COLUMN IF NOT EXISTS "schema_valid" BOOLEAN NOT NULL DEFAULT TRUE;
CREATE INDEX IF NOT EXISTS "idx_mpesa_callbacks_verification" ON "mpesa_callbacks"("rejected","verification_status","created_at");

ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "timed_out_at" TIMESTAMPTZ;
ALTER TABLE "payment_intents" ADD COLUMN IF NOT EXISTS "timeout_reason" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "idx_payment_intents_status_expires" ON "payment_intents"("status","expires_at");

ALTER TABLE "agency_invoices" ADD COLUMN IF NOT EXISTS "grace_ends_at" TIMESTAMPTZ;
ALTER TABLE "agency_invoices" ADD COLUMN IF NOT EXISTS "reminder_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "agency_invoices" ADD COLUMN IF NOT EXISTS "last_reminded_at" TIMESTAMPTZ;
ALTER TABLE "agency_invoices" ADD COLUMN IF NOT EXISTS "auto_generated" BOOLEAN NOT NULL DEFAULT FALSE;
-- Idempotent recurring monthly subscription invoices: one per agency + YYYY-MM.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agency_invoices_agency_period"
  ON "agency_invoices"("agency_id","billing_period")
  WHERE "kind" = 'subscription' AND "billing_period" <> '';

ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "matched_by" TEXT NOT NULL DEFAULT '';
ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "matched_at" TIMESTAMPTZ;
ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "reconciliation_note" TEXT NOT NULL DEFAULT '';
ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "reversed_at" TIMESTAMPTZ;
ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "reversal_reason" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_matched_at" ON "mpesa_transactions"("matched_at");

-- Append-only reconciliation ledger. A reversal / unmatch adds a NEW row; it
-- never edits or deletes history. The trigger below is enforced in Postgres too.
CREATE TABLE IF NOT EXISTS "reconciliation_audit_log" (
  "id" TEXT PRIMARY KEY,
  "transaction_id" TEXT NOT NULL,
  "mpesa_receipt_number" TEXT NOT NULL,
  "action" TEXT NOT NULL,
  "matched_by" TEXT NOT NULL DEFAULT '',
  "matched_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "reconciliation_note" TEXT NOT NULL DEFAULT '',
  "audit_reason" TEXT NOT NULL DEFAULT '',
  "previous_match_status" TEXT NOT NULL DEFAULT '',
  "new_match_status" TEXT NOT NULL DEFAULT '',
  "invoice_id" TEXT NOT NULL DEFAULT '',
  "previous_invoice_id" TEXT NOT NULL DEFAULT '',
  "agency_id" TEXT NOT NULL DEFAULT '',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_reconciliation_audit_tx" ON "reconciliation_audit_log"("transaction_id","created_at");
CREATE INDEX IF NOT EXISTS "idx_reconciliation_audit_created" ON "reconciliation_audit_log"("created_at");

CREATE OR REPLACE FUNCTION "prevent_reconciliation_audit_mutation"() RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'reconciliation_audit_log is append-only';
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS "trg_reconciliation_audit_immutable" ON "reconciliation_audit_log";
CREATE TRIGGER "trg_reconciliation_audit_immutable"
  BEFORE UPDATE OR DELETE ON "reconciliation_audit_log"
  FOR EACH ROW EXECUTE FUNCTION "prevent_reconciliation_audit_mutation"();

-- Feature grants (boosts, extra caretaker seats) are earned only from PAID
-- invoices; degraded/overdue agencies lose *new* feature usage, never access
-- to their existing invoices or printable receipts.
CREATE TABLE IF NOT EXISTS "agency_entitlements" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "invoice_id" TEXT NOT NULL REFERENCES "agency_invoices"("id") ON DELETE CASCADE,
  "feature_key" TEXT NOT NULL,
  "quantity" INTEGER NOT NULL DEFAULT 0,
  "starts_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "ends_at" TIMESTAMPTZ,
  "status" TEXT NOT NULL DEFAULT 'ACTIVE',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agency_entitlements_source"
  ON "agency_entitlements"("agency_id","invoice_id","feature_key");
CREATE INDEX IF NOT EXISTS "idx_agency_entitlements_agency" ON "agency_entitlements"("agency_id","status");

CREATE TABLE IF NOT EXISTS "agency_feature_usage" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "feature_key" TEXT NOT NULL,
  "entitlement_id" TEXT REFERENCES "agency_entitlements"("id") ON DELETE SET NULL,
  "actor_name" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_agency_feature_usage_agency" ON "agency_feature_usage"("agency_id","feature_key");

-- One delivery record per invoice + reminder stage + channel (SMS/WhatsApp/email).
CREATE TABLE IF NOT EXISTS "billing_reminders" (
  "id" TEXT PRIMARY KEY,
  "invoice_id" TEXT NOT NULL REFERENCES "agency_invoices"("id") ON DELETE CASCADE,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "stage" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "recipient" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'queued',
  "provider_ref" TEXT NOT NULL DEFAULT '',
  "message" TEXT NOT NULL DEFAULT '',
  "error" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_billing_reminders_stage_channel"
  ON "billing_reminders"("invoice_id","stage","channel");
CREATE INDEX IF NOT EXISTS "idx_billing_reminders_agency" ON "billing_reminders"("agency_id","created_at");
