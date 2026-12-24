-- ---------------------------------------------------------------------------
-- 0018 — Remaining security controls for agency billing on Till 9597373
-- (Beavon Atambo), building on 0016 + 0017. Additive and replayable.
--
--   * Globally unique CheckoutRequestID / MerchantRequestID bindings on
--     payment_intents (atomic FOR UPDATE settlement in the service layer).
--   * PII-safe hashed-phone lookup fallback for C2B auto-matching.
--   * Immutable reconciliation_audit_log identity/reason/IP/timestamp fields
--     (the 0017 trigger already blocks UPDATE/DELETE on every column).
--   * Refresh-token rotation, reuse detection and short access TTLs on
--     auth_sessions.
--   * One canonical brand identity: Ambua Nest Realty (no trading name).
-- ---------------------------------------------------------------------------

CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_checkout_global"
  ON "payment_intents"("checkout_request_id") WHERE "checkout_request_id" <> '';
CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_merchant_global"
  ON "payment_intents"("merchant_request_id") WHERE "merchant_request_id" <> '';

ALTER TABLE "mpesa_transactions" ADD COLUMN IF NOT EXISTS "phone_hash" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_phone_hash"
  ON "mpesa_transactions"("phone_hash","match_status");

ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "owner_phone_hash" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "idx_agencies_owner_phone_hash" ON "agencies"("owner_phone_hash");
UPDATE "agencies" AS a
  SET "owner_phone_hash" = encode(sha256(
    (CASE
      WHEN n.d ~ '^254[17][0-9]{8}$' THEN n.d
      WHEN n.d ~ '^0[17][0-9]{8}$' THEN '254' || substring(n.d from 2)
      WHEN n.d ~ '^[17][0-9]{8}$' THEN '254' || n.d
      ELSE ''
    END)::bytea
  ), 'hex')
  FROM (
    SELECT id,
      regexp_replace(regexp_replace(coalesce("owner_phone", ''), '[^0-9]', '', 'g'), '^00254', '254') AS d
    FROM "agencies"
  ) AS n
  WHERE a.id = n.id AND a."owner_phone_hash" = '';

UPDATE "mpesa_transactions" AS t
  SET "phone_hash" = encode(sha256(
    (CASE
      WHEN n.d ~ '^254[17][0-9]{8}$' THEN n.d
      WHEN n.d ~ '^0[17][0-9]{8}$' THEN '254' || substring(n.d from 2)
      WHEN n.d ~ '^[17][0-9]{8}$' THEN '254' || n.d
      ELSE ''
    END)::bytea
  ), 'hex')
  FROM (
    SELECT id,
      regexp_replace(regexp_replace(coalesce("phone", ''), '[^0-9]', '', 'g'), '^00254', '254') AS d
    FROM "mpesa_transactions"
  ) AS n
  WHERE t.id = n.id AND t."phone_hash" = '';

ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "actor_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "reason" TEXT NOT NULL DEFAULT '';
ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "ip" TEXT NOT NULL DEFAULT '';
ALTER TABLE "reconciliation_audit_log" ADD COLUMN IF NOT EXISTS "timestamp" TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS "idx_reconciliation_audit_actor" ON "reconciliation_audit_log"("actor_id","timestamp");

ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_token_hash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_expires_at" TIMESTAMPTZ;
ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "refresh_rotated_at" TIMESTAMPTZ;
ALTER TABLE "auth_sessions" ADD COLUMN IF NOT EXISTS "family_id" TEXT NOT NULL DEFAULT '';
CREATE UNIQUE INDEX IF NOT EXISTS "uq_auth_sessions_refresh_hash"
  ON "auth_sessions"("refresh_token_hash") WHERE "refresh_token_hash" <> '';
CREATE INDEX IF NOT EXISTS "idx_auth_sessions_family" ON "auth_sessions"("family_id");

-- Eliminate stale trading-name strings from runtime branding and receipts.
UPDATE "agencies"
  SET "display_name" = 'Ambua Nest Realty'
  WHERE "display_name" ILIKE '%Eldoret House Finder%';
UPDATE "agencies"
  SET "receipt_thank_you_note" = REPLACE("receipt_thank_you_note", ' (Eldoret House Finder)', '')
  WHERE "receipt_thank_you_note" ILIKE '%Eldoret House Finder%';
