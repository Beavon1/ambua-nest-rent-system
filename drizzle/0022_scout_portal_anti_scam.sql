-- ---------------------------------------------------------------------------
-- 0022 — Dedicated Scout Portal + server-side Anti-Scam Audit Gate
--
-- Additive and replayable. Existing landlord, lease, rent-ledger and M-Pesa
-- tables are deliberately untouched. The 0021 single-media CHECK constraint is
-- retained: scout_only listings use TikTok media and never an R2 upload.
-- ---------------------------------------------------------------------------

ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "account_type" TEXT NOT NULL DEFAULT 'manager';
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "trusted_bypass" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "allowed_secondary_handles" TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "primary_county" TEXT NOT NULL DEFAULT 'Uasin Gishu';
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "primary_city" TEXT NOT NULL DEFAULT 'Eldoret';
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "operating_estates" TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "approved_listings_count" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "scout_terms_accepted_at" TIMESTAMPTZ NULL;
ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "scout_access_code_hash" TEXT NOT NULL DEFAULT '';

ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "county" TEXT NOT NULL DEFAULT 'Uasin Gishu';
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "city" TEXT NOT NULL DEFAULT 'Eldoret';
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "call_phone" TEXT NOT NULL DEFAULT '';
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "whatsapp_phone" TEXT NOT NULL DEFAULT '';
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "audit_status" TEXT NOT NULL DEFAULT 'clean';
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "risk_score" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "audit_flags" JSONB NOT NULL DEFAULT '[]'::jsonb;
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "oembed_metadata" JSONB NOT NULL DEFAULT '{}'::jsonb;
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "audited_at" TIMESTAMPTZ NULL;

-- Existing databases created the original three-value verification CHECK in
-- 0020. Replace only that constraint when its definition is stale; the guard is
-- keyed by both conname and conrelid and the whole block is replay-safe.
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_marketplace_agents_status'
      AND conrelid = to_regclass('public.marketplace_agents')
      AND pg_get_constraintdef(oid) NOT LIKE '%flagged%'
  ) THEN
    ALTER TABLE "marketplace_agents" DROP CONSTRAINT "chk_marketplace_agents_status";
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_marketplace_agents_status'
      AND conrelid = to_regclass('public.marketplace_agents')
  ) THEN
    ALTER TABLE "marketplace_agents"
      ADD CONSTRAINT "chk_marketplace_agents_status"
      CHECK ("verification_status" IN ('pending', 'verified', 'flagged', 'suspended'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_marketplace_agents_account_type'
      AND conrelid = to_regclass('public.marketplace_agents')
  ) THEN
    ALTER TABLE "marketplace_agents"
      ADD CONSTRAINT "chk_marketplace_agents_account_type"
      CHECK ("account_type" IN ('scout_only', 'manager', 'admin'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_audit_status'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_audit_status"
      CHECK ("audit_status" IN ('clean', 'flagged_review', 'blocked'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "listing_phone_history" (
  "id" TEXT PRIMARY KEY,
  "listing_id" TEXT NOT NULL REFERENCES "property_listings"("id") ON DELETE CASCADE,
  "agent_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "phone_type" TEXT NOT NULL DEFAULT 'call',
  "old_phone" TEXT NOT NULL DEFAULT '',
  "new_phone" TEXT NOT NULL,
  "changed_by" TEXT NOT NULL,
  "source" TEXT NOT NULL,
  "changed_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_listing_phone_history_listing" ON "listing_phone_history"("listing_id", "changed_at");
CREATE INDEX IF NOT EXISTS "idx_listing_phone_history_agent" ON "listing_phone_history"("agent_id", "changed_at");
CREATE INDEX IF NOT EXISTS "idx_property_listings_audit" ON "property_listings"("audit_status", "moderation_status");

CREATE TABLE IF NOT EXISTS "marketplace_audit_settings" (
  "id" TEXT PRIMARY KEY DEFAULT 'default',
  "denylist_handles" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "denylist_names" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "rent_bands" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "first_post_probation_listings" INTEGER NOT NULL DEFAULT 2,
  "phone_change_window_days" INTEGER NOT NULL DEFAULT 7,
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- The platform owner's seeded profile is an administrator, never a scout_only
-- account. This is replay-safe and does not alter any other agent.
UPDATE "marketplace_agents"
SET "account_type" = 'admin', "trusted_bypass" = TRUE, "updated_at" = NOW()
WHERE "id" = 'ambua-nest-primary-agent';

-- Safe defaults; deployments can edit this row or use the environment override.
INSERT INTO "marketplace_audit_settings" (
  "id", "denylist_handles", "denylist_names", "rent_bands",
  "first_post_probation_listings", "phone_change_window_days"
) VALUES (
  'default',
  '["cribhunterseldoret", "cribhuntereldoret", "cribhunters"]'::jsonb,
  '["Crib Hunters Eldoret", "Crib Hunter Eldoret"]'::jsonb,
  '{}'::jsonb,
  2,
  7
) ON CONFLICT ("id") DO NOTHING;
