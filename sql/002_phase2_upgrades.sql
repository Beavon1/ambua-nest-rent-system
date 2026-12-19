-- =============================================================================
-- Ambua Nest Realty — Phase 2 upgrades (002)
-- =============================================================================
-- Idempotent, replay-safe migration. Applied automatically by
-- `src/db/bootstrap.ts` (every statement runs inside a savepoint), and kept
-- here as the canonical, human-readable copy that an operator can replay by
-- hand against a Render PostgreSQL instance:
--
--   psql "$DATABASE_URL" -f sql/002_phase2_upgrades.sql
--
-- Rules honoured (see drizzle/README.md → "Bootstrap transaction safety"):
--   • every CREATE TABLE / INDEX / ADD COLUMN is IF NOT EXISTS
--   • no bare ADD CONSTRAINT (guards live in bootstrap.ts)
--   • the partial unique index on payments.mpesa_code is only created after a
--     pre-check proves there are no duplicate live codes (a duplicate would
--     raise 23505 and poison the boot transaction)
--
-- Contents
--   1. Per-plot caretaker toggle + caretaker stamp metadata
--   2. 3-stage payment approval lifecycle + verification codes + credits/voids
--   3. Commission proof paste & agency counter-stamp columns (remittances)
--   4. Commission proof ledger, landlord management agreements,
--      receipt-verification tokens
--   5. Duplicate-M-Pesa pre-check + partial unique index (VOID rows excluded)
-- =============================================================================

-- 1. Plot caretaker toggle & caretaker stamp metadata -------------------------
ALTER TABLE plots ADD COLUMN IF NOT EXISTS has_caretaker BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_stamp_name TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_stamp_title TEXT NOT NULL DEFAULT 'CARETAKER / CLERK';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_seal_url TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS caretaker_signature_code TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS commission_rate DOUBLE PRECISION NOT NULL DEFAULT 5;

-- 2. 3-stage payment approval lifecycle ---------------------------------------
ALTER TABLE payments ADD COLUMN IF NOT EXISTS approval_stage TEXT NOT NULL DEFAULT 'final_approved';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS verification_code TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage1_at TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage1_by TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage2_at TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage2_by TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage3_at TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage3_by TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS stage_receipt_json TEXT NOT NULL DEFAULT '{}';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS credit_applied DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE payments ADD COLUMN IF NOT EXISTS voided_at TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS void_reason TEXT NOT NULL DEFAULT '';
-- offline tick-sheet reconciliation (printed [ ] box synced back online)
ALTER TABLE payments ADD COLUMN IF NOT EXISTS offline_ticked_at TEXT NOT NULL DEFAULT '';
ALTER TABLE payments ADD COLUMN IF NOT EXISTS offline_ticked_by TEXT NOT NULL DEFAULT '';

-- 3. Commission proof paste & agency counter-stamp ----------------------------
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS due_date TEXT NOT NULL DEFAULT '';
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS arrears_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS deduction_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_raw_message TEXT NOT NULL DEFAULT '';
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_code TEXT NOT NULL DEFAULT '';
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS proof_message_at TEXT NOT NULL DEFAULT '';
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS verified_at TEXT NOT NULL DEFAULT '';
ALTER TABLE remittances ADD COLUMN IF NOT EXISTS verified_by TEXT NOT NULL DEFAULT '';

-- 4a. Commission proof ledger (immutable proof pastes) ------------------------
CREATE TABLE IF NOT EXISTS commission_proofs (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  remittance_id TEXT NOT NULL DEFAULT '',
  plot_id TEXT NOT NULL DEFAULT '',
  billing_period TEXT NOT NULL DEFAULT '',
  raw_message TEXT NOT NULL DEFAULT '',
  mpesa_code TEXT NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  message_at TEXT NOT NULL DEFAULT '',
  verified_by TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '',
  stamp_label TEXT NOT NULL DEFAULT 'COMMISSION PAID — VERIFIED BY AMBUA NEST REALTY',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_commission_proofs_agency ON commission_proofs(agency_id);
CREATE INDEX IF NOT EXISTS idx_commission_proofs_remittance ON commission_proofs(remittance_id);
CREATE INDEX IF NOT EXISTS idx_commission_proofs_code ON commission_proofs(mpesa_code);

-- 4b. Landlord management agreements & e-signature ---------------------------
CREATE TABLE IF NOT EXISTS landlord_agreements (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  landlord_name TEXT NOT NULL DEFAULT '',
  landlord_phone TEXT NOT NULL DEFAULT '',
  landlord_id_ref TEXT NOT NULL DEFAULT '',
  plot_ids_json TEXT NOT NULL DEFAULT '[]',
  plot_names_json TEXT NOT NULL DEFAULT '[]',
  management_fee_rate DOUBLE PRECISION NOT NULL DEFAULT 5,
  payout_day INTEGER NOT NULL DEFAULT 11,
  payout_rules TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending_signature',
  sign_token TEXT NOT NULL DEFAULT '',
  sign_token_hash TEXT NOT NULL DEFAULT '',
  signer_name TEXT NOT NULL DEFAULT '',
  signer_phone TEXT NOT NULL DEFAULT '',
  signature_data TEXT NOT NULL DEFAULT '',
  signature_method TEXT NOT NULL DEFAULT '',
  signed_at TEXT NOT NULL DEFAULT '',
  document_hash TEXT NOT NULL DEFAULT '',
  signed_ip_hash TEXT NOT NULL DEFAULT '',
  effective_from TEXT NOT NULL DEFAULT '',
  created_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_landlord_agreements_agency ON landlord_agreements(agency_id);
CREATE INDEX IF NOT EXISTS idx_landlord_agreements_status ON landlord_agreements(status);
CREATE INDEX IF NOT EXISTS idx_landlord_agreements_token_hash ON landlord_agreements(sign_token_hash);

-- 4c. Scoped, revocable receipt-verification tokens --------------------------
CREATE TABLE IF NOT EXISTS receipt_verifications (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  payment_id TEXT NOT NULL DEFAULT '',
  token_hash TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'receipt',
  issued_by TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  view_count INTEGER NOT NULL DEFAULT 0,
  last_viewed_at TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_receipt_verifications_hash ON receipt_verifications(token_hash);
CREATE INDEX IF NOT EXISTS idx_receipt_verifications_payment ON receipt_verifications(payment_id);

-- 5. Duplicate M-Pesa pre-check, then the partial unique index ---------------
-- Only live (non-void) rows participate. If historical duplicates exist the
-- index is skipped with a warning instead of aborting the boot transaction.
DO $$
DECLARE
  duplicate_codes INTEGER;
BEGIN
  SELECT COUNT(*) INTO duplicate_codes
  FROM (
    SELECT mpesa_code
    FROM payments
    WHERE COALESCE(mpesa_code, '') <> ''
      AND approval_stage <> 'voided'
    GROUP BY mpesa_code
    HAVING COUNT(*) > 1
  ) duplicates;

  IF duplicate_codes = 0 THEN
    CREATE UNIQUE INDEX IF NOT EXISTS uq_payments_mpesa_code_live
      ON payments(mpesa_code)
      WHERE COALESCE(mpesa_code, '') <> '' AND approval_stage <> 'voided';
  ELSE
    RAISE WARNING 'Skipped uq_payments_mpesa_code_live: % duplicate live M-Pesa code(s) need reconciliation first', duplicate_codes;
  END IF;
END $$;

-- 6. Brand scrub: the sole official name is Ambua Nest Realty ----------------
UPDATE agencies
   SET display_name = 'Ambua Nest Realty'
 WHERE display_name = 'Eldoret House Finder';
ALTER TABLE agencies ALTER COLUMN display_name SET DEFAULT 'Ambua Nest Realty';
UPDATE agencies
   SET receipt_thank_you_note = REPLACE(receipt_thank_you_note, ' (Eldoret House Finder)', '')
 WHERE receipt_thank_you_note LIKE '% (Eldoret House Finder)%';
