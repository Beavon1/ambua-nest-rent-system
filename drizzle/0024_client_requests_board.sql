-- ---------------------------------------------------------------------------
-- 0024 — Client Requests Board, Hybrid Phone Unlock, Admin Penalties &
--        Live-Only Automated TikTok Cross-Posting.
--
-- Additive & replayable: every CREATE / ALTER / INDEX uses IF NOT EXISTS.
-- ---------------------------------------------------------------------------

-- Extend existing house_requests table without breaking legacy readers.
ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "request_code" TEXT NOT NULL DEFAULT '';
ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "area" TEXT NOT NULL DEFAULT '';
ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "budget_max_kes" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "house_requests" ADD COLUMN IF NOT EXISTS "requester_phone" TEXT NOT NULL DEFAULT '';

-- Backfill new columns from legacy columns on existing rows.
UPDATE "house_requests"
SET "requester_phone" = "client_phone"
WHERE "requester_phone" = '' AND "client_phone" <> '';

UPDATE "house_requests"
SET "budget_max_kes" = "max_budget_kes"
WHERE "budget_max_kes" = 0 AND "max_budget_kes" > 0;

UPDATE "house_requests"
SET "area" = COALESCE("preferred_areas"[1], '')
WHERE "area" = '' AND array_length("preferred_areas", 1) > 0 AND COALESCE("preferred_areas"[1], '') <> 'all';

CREATE INDEX IF NOT EXISTS "idx_house_requests_status_area_unit"
  ON "house_requests" ("status", "area", "unit_type");

CREATE UNIQUE INDEX IF NOT EXISTS "uq_house_requests_code"
  ON "house_requests" ("request_code")
  WHERE "request_code" <> '';

-- Scout pitch responses to open house requests.
CREATE TABLE IF NOT EXISTS "house_request_responses" (
  "id" TEXT PRIMARY KEY,
  "request_id" TEXT NOT NULL REFERENCES "house_requests"("id") ON DELETE CASCADE,
  "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "pitch_note" TEXT NOT NULL DEFAULT '',
  "listing_code" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_house_request_responses_request"
  ON "house_request_responses" ("request_id", "created_at");
CREATE INDEX IF NOT EXISTS "idx_house_request_responses_scout"
  ON "house_request_responses" ("scout_id", "created_at");

-- 24h scouting claims (max 2 active claims per request).
CREATE TABLE IF NOT EXISTS "house_request_claims" (
  "id" TEXT PRIMARY KEY,
  "request_id" TEXT NOT NULL REFERENCES "house_requests"("id") ON DELETE CASCADE,
  "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "claimed_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "expires_at" TIMESTAMPTZ NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active'
);
CREATE INDEX IF NOT EXISTS "idx_house_request_claims_lookup"
  ON "house_request_claims" ("request_id", "scout_id", "expires_at");
CREATE INDEX IF NOT EXISTS "idx_house_request_claims_active"
  ON "house_request_claims" ("request_id", "status", "expires_at");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_house_request_claims_status'
      AND conrelid = to_regclass('public.house_request_claims')
  ) THEN
    ALTER TABLE "house_request_claims"
      ADD CONSTRAINT "chk_house_request_claims_status"
      CHECK ("status" IN ('active', 'expired', 'released', 'fulfilled'));
  END IF;
END $$;

-- Audit log of every requester phone unlock.
CREATE TABLE IF NOT EXISTS "house_request_phone_unlocks" (
  "id" TEXT PRIMARY KEY,
  "request_id" TEXT NOT NULL REFERENCES "house_requests"("id") ON DELETE CASCADE,
  "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "method" TEXT NOT NULL,
  "listing_code" TEXT NOT NULL DEFAULT '',
  "unlocked_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_house_request_phone_unlocks_scout_time"
  ON "house_request_phone_unlocks" ("scout_id", "unlocked_at");
CREATE INDEX IF NOT EXISTS "idx_house_request_phone_unlocks_request"
  ON "house_request_phone_unlocks" ("request_id", "unlocked_at");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_house_request_phone_unlocks_method'
      AND conrelid = to_regclass('public.house_request_phone_unlocks')
  ) THEN
    ALTER TABLE "house_request_phone_unlocks"
      ADD CONSTRAINT "chk_house_request_phone_unlocks_method"
      CHECK ("method" IN ('matching_listing', 'scouting_claim', 'admin'));
  END IF;
END $$;

-- Per-scout lead penalties (strikes & temporary unlock suspensions).
CREATE TABLE IF NOT EXISTS "scout_lead_penalties" (
  "id" TEXT PRIMARY KEY,
  "scout_id" TEXT NOT NULL UNIQUE REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "strike_count" INTEGER NOT NULL DEFAULT 0,
  "unlocks_suspended_until" TIMESTAMPTZ NULL,
  "last_reason" TEXT NOT NULL DEFAULT '',
  "updated_by" TEXT NOT NULL DEFAULT '',
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Connected TikTok accounts for live-only automated cross-posting.
CREATE TABLE IF NOT EXISTS "scout_tiktok_accounts" (
  "id" TEXT PRIMARY KEY,
  "scout_id" TEXT NOT NULL UNIQUE REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "tiktok_open_id" TEXT NOT NULL DEFAULT '',
  "tiktok_handle" TEXT NOT NULL DEFAULT '',
  "access_token_encrypted" TEXT NOT NULL DEFAULT '',
  "refresh_token_encrypted" TEXT NOT NULL DEFAULT '',
  "auto_cross_post" BOOLEAN NOT NULL DEFAULT FALSE,
  "connected_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- TikTok direct video publish tracking (polled by /api/cron/tiktok-status).
CREATE TABLE IF NOT EXISTS "listing_tiktok_publishes" (
  "id" TEXT PRIMARY KEY,
  "listing_id" TEXT NOT NULL REFERENCES "property_listings"("id") ON DELETE CASCADE,
  "scout_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "publish_id" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "tiktok_video_id" TEXT NOT NULL DEFAULT '',
  "tiktok_video_url" TEXT NOT NULL DEFAULT '',
  "error_message" TEXT NOT NULL DEFAULT '',
  "last_checked_at" TIMESTAMPTZ NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_listing_tiktok_publishes_status"
  ON "listing_tiktok_publishes" ("status", "updated_at");
CREATE INDEX IF NOT EXISTS "idx_listing_tiktok_publishes_listing"
  ON "listing_tiktok_publishes" ("listing_id", "created_at");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_listing_tiktok_publishes_status'
      AND conrelid = to_regclass('public.listing_tiktok_publishes')
  ) THEN
    ALTER TABLE "listing_tiktok_publishes"
      ADD CONSTRAINT "chk_listing_tiktok_publishes_status"
      CHECK ("status" IN ('pending', 'processing', 'published', 'failed'));
  END IF;
END $$;
