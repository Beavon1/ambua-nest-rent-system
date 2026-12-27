-- 0030 — One-time scout activation links (replaces the SMS/WhatsApp registration OTP).
-- Only a SHA-256 hash of the 32-byte token is stored; expiry is 24 hours and
-- both columns are cleared when the link is used. Idempotent for bootstrap replay.
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "phone_verified_at" timestamp with time zone;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "activation_token_hash" text;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "activation_expires_at" timestamp with time zone;
CREATE INDEX IF NOT EXISTS "idx_marketplace_agents_activation_token_hash" ON "marketplace_agents" ("activation_token_hash");
