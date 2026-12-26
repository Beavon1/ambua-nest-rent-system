-- ---------------------------------------------------------------------------
-- 0024 — Scout password authentication and one-time phone verification
--
-- Additive and replayable. The legacy scout_access_code_hash column is kept for
-- old rows, but sign-in no longer uses it. Codes are stored only as SHA-256
-- hashes; password hashes use the existing scrypt format.
-- ---------------------------------------------------------------------------

ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "password_hash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "phone_verified_at" TIMESTAMPTZ NULL;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "registration_code_hash" TEXT NOT NULL DEFAULT '';
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "registration_code_expires_at" TIMESTAMPTZ NULL;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "registration_code_consumed_at" TIMESTAMPTZ NULL;

CREATE TABLE IF NOT EXISTS "registration_verifications" (
  "id" TEXT PRIMARY KEY,
  "agent_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "phone" TEXT NOT NULL,
  "whatsapp_phone" TEXT NOT NULL DEFAULT '',
  "purpose" TEXT NOT NULL DEFAULT 'registration',
  "code_hash" TEXT NOT NULL,
  "expires_at" TIMESTAMPTZ NOT NULL,
  "consumed_at" TIMESTAMPTZ NULL,
  "idempotency_key" TEXT NOT NULL,
  "sms_status" TEXT NOT NULL DEFAULT 'pending',
  "whatsapp_status" TEXT NOT NULL DEFAULT 'pending',
  "sms_provider_id" TEXT NOT NULL DEFAULT '',
  "whatsapp_provider_id" TEXT NOT NULL DEFAULT '',
  "sms_sent_at" TIMESTAMPTZ NULL,
  "whatsapp_sent_at" TIMESTAMPTZ NULL,
  "sms_error" TEXT NOT NULL DEFAULT '',
  "whatsapp_error" TEXT NOT NULL DEFAULT '',
  "sms_attempts" INTEGER NOT NULL DEFAULT 0,
  "whatsapp_attempts" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE "registration_verifications" ADD COLUMN IF NOT EXISTS "sms_sent_at" TIMESTAMPTZ NULL;
ALTER TABLE "registration_verifications" ADD COLUMN IF NOT EXISTS "whatsapp_sent_at" TIMESTAMPTZ NULL;

CREATE UNIQUE INDEX IF NOT EXISTS "uq_registration_verifications_idempotency"
  ON "registration_verifications"("idempotency_key");
CREATE INDEX IF NOT EXISTS "idx_registration_verifications_agent_purpose"
  ON "registration_verifications"("agent_id", "purpose", "created_at");
CREATE INDEX IF NOT EXISTS "idx_registration_verifications_phone_purpose"
  ON "registration_verifications"("phone", "purpose", "created_at");
