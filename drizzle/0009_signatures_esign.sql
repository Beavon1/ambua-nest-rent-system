-- ---------------------------------------------------------------------------
-- 0009 — Signature & stamp vault, e-signed receipts and the e-signing module
--        (tenancy agreements + property management agreements).
--
-- Additive and idempotent: every statement is safe to replay, which is what
-- lets `npm run check:ddl` and the Render boot transaction both pass.
-- ---------------------------------------------------------------------------

-- payments: signed-receipt snapshots + approval stamping
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "approved_at" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "approved_by_role" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_signature_snapshot" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_signer_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_signer_title" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "agency_stamp_json" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_signature_snapshot" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_stamp_json" TEXT NOT NULL DEFAULT '{}';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_signed_at" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "landlord_signed_by_name" TEXT NOT NULL DEFAULT '';

-- signature_vault: one live signature (+ optional stamp) per signer per agency
CREATE TABLE IF NOT EXISTS "signature_vault" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "signer_type" TEXT NOT NULL DEFAULT 'agency',
  "signer_key" TEXT NOT NULL DEFAULT '',
  "signer_name" TEXT NOT NULL DEFAULT '',
  "signature_title" TEXT NOT NULL DEFAULT '',
  "signature_url" TEXT NOT NULL DEFAULT '',
  "signature_kind" TEXT NOT NULL DEFAULT '',
  "typed_signature" TEXT NOT NULL DEFAULT '',
  "stamp_mode" TEXT NOT NULL DEFAULT 'none',
  "stamp_image_url" TEXT NOT NULL DEFAULT '',
  "stamp_entity_name" TEXT NOT NULL DEFAULT '',
  "stamp_tagline" TEXT NOT NULL DEFAULT '',
  "stamp_registration" TEXT NOT NULL DEFAULT '',
  "stamp_box_text" TEXT NOT NULL DEFAULT '',
  "stamp_color" TEXT NOT NULL DEFAULT '#064E3B',
  "stamp_rotation" INTEGER NOT NULL DEFAULT -6,
  "stamp_opacity" DOUBLE PRECISION NOT NULL DEFAULT 0.9,
  "saved_at" TEXT NOT NULL DEFAULT '',
  "saved_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_signature_vault_signer" ON "signature_vault"("agency_id","signer_type","signer_key");
CREATE INDEX IF NOT EXISTS "idx_signature_vault_agency" ON "signature_vault"("agency_id","signer_type");

-- esign_documents: tenancy + property management agreements
CREATE TABLE IF NOT EXISTS "esign_documents" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "doc_type" TEXT NOT NULL DEFAULT 'tenancy',
  "reference" TEXT NOT NULL DEFAULT '',
  "title" TEXT NOT NULL DEFAULT '',
  "plot_id" TEXT NOT NULL DEFAULT '',
  "tenant_id" TEXT NOT NULL DEFAULT '',
  "landlord_name" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'draft',
  "payload_json" TEXT NOT NULL DEFAULT '{}',
  "terms_text" TEXT NOT NULL DEFAULT '',
  "document_hash" TEXT NOT NULL DEFAULT '',
  "agreement_id" TEXT NOT NULL DEFAULT '',
  "version" INTEGER NOT NULL DEFAULT 1,
  "issued_at" TEXT NOT NULL DEFAULT '',
  "executed_at" TEXT NOT NULL DEFAULT '',
  "voided_at" TEXT NOT NULL DEFAULT '',
  "void_reason" TEXT NOT NULL DEFAULT '',
  "locked" BOOLEAN NOT NULL DEFAULT FALSE,
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_esign_reference" ON "esign_documents"("agency_id","reference");
CREATE INDEX IF NOT EXISTS "idx_esign_agency_status" ON "esign_documents"("agency_id","status");
CREATE INDEX IF NOT EXISTS "idx_esign_plot" ON "esign_documents"("plot_id");
CREATE INDEX IF NOT EXISTS "idx_esign_tenant" ON "esign_documents"("tenant_id");

-- esign_tokens: expiring signing links (only the hash is stored)
CREATE TABLE IF NOT EXISTS "esign_tokens" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "document_id" TEXT NOT NULL REFERENCES "esign_documents"("id") ON DELETE CASCADE,
  "party" TEXT NOT NULL,
  "token_hash" TEXT NOT NULL,
  "token_tail" TEXT NOT NULL DEFAULT '',
  "expires_at" TIMESTAMPTZ,
  "used_at" TEXT NOT NULL DEFAULT '',
  "revoked_at" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_esign_token_hash" ON "esign_tokens"("token_hash");
CREATE INDEX IF NOT EXISTS "idx_esign_token_document" ON "esign_tokens"("document_id","party");

-- esign_signatures: append-only signing audit trail
CREATE TABLE IF NOT EXISTS "esign_signatures" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "document_id" TEXT NOT NULL REFERENCES "esign_documents"("id") ON DELETE CASCADE,
  "party" TEXT NOT NULL,
  "signer_name" TEXT NOT NULL DEFAULT '',
  "signer_role" TEXT NOT NULL DEFAULT '',
  "signature_kind" TEXT NOT NULL DEFAULT 'typed',
  "signature_snapshot" TEXT NOT NULL DEFAULT '',
  "stamp_snapshot_json" TEXT NOT NULL DEFAULT '{}',
  "document_hash" TEXT NOT NULL DEFAULT '',
  "signature_hash" TEXT NOT NULL DEFAULT '',
  "token_id" TEXT NOT NULL DEFAULT '',
  "ip" TEXT NOT NULL DEFAULT '',
  "user_agent" TEXT NOT NULL DEFAULT '',
  "notes" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_esign_signature_party" ON "esign_signatures"("document_id","party");
CREATE INDEX IF NOT EXISTS "idx_esign_signature_agency" ON "esign_signatures"("agency_id","document_id");
