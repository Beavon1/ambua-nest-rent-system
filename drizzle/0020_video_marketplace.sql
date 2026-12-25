-- ---------------------------------------------------------------------------
-- 0020 — Eldoret Video House-Hunting Marketplace & WhatsApp Auto-Matcher
--        (Ambua Nest Realty). Phase 1 + Phase 2.
--
-- Additive & replayable: every CREATE / ALTER uses IF NOT EXISTS and the same
-- DDL is mirrored by the boot-time bootstrap (`src/db/bootstrap.ts`) and
-- `src/db/schema.ts`.
--
--   * `marketplace_agents`    — verified Eldoret house hunters / agencies that
--                               may publish listings. Bound to a portal
--                               workspace (`agency_id`) + optional staff login
--                               (`user_id`). Only `verified` agents go live.
--   * `property_listings`     — video walkthrough listings (bedsitter, 1br,
--                               2br, 3br_plus, commercial_shop — single rooms
--                               are rejected by CHECK + application policy).
--   * `house_requests`        — "I am looking for…" requests from tenants.
--   * `whatsapp_inbound_log`  — idempotency log for the WhatsApp auto-matcher
--                               (`message_id` is the unique replay key).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "marketplace_agents" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "user_id" TEXT NOT NULL DEFAULT '',
  "full_name" TEXT NOT NULL,
  "agency_name" TEXT NOT NULL DEFAULT '',
  "phone" TEXT NOT NULL,
  "whatsapp_phone" TEXT NOT NULL DEFAULT '',
  "id_or_brs_ref" TEXT NOT NULL DEFAULT '',
  "eldoret_areas" TEXT[] NOT NULL DEFAULT '{}',
  "verification_status" TEXT NOT NULL DEFAULT 'pending',
  "verification_note" TEXT NOT NULL DEFAULT '',
  "verified_by" TEXT NOT NULL DEFAULT '',
  "verified_at" TIMESTAMPTZ NULL,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_marketplace_agents_phone" ON "marketplace_agents" ("phone");
CREATE UNIQUE INDEX IF NOT EXISTS "uq_marketplace_agents_identity" ON "marketplace_agents" ("agency_id", "user_id");
CREATE INDEX IF NOT EXISTS "idx_marketplace_agents_status" ON "marketplace_agents" ("verification_status");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_marketplace_agents_status'
      AND conrelid = to_regclass('public.marketplace_agents')
  ) THEN
    ALTER TABLE "marketplace_agents"
      ADD CONSTRAINT "chk_marketplace_agents_status"
      CHECK ("verification_status" IN ('pending', 'verified', 'suspended'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "property_listings" (
  "id" TEXT PRIMARY KEY,
  "listing_code" TEXT NOT NULL,
  "agent_id" TEXT NOT NULL REFERENCES "marketplace_agents"("id") ON DELETE CASCADE,
  "title" TEXT NOT NULL,
  "description" TEXT NOT NULL DEFAULT '',
  "unit_type" TEXT NOT NULL,
  "eldoret_area" TEXT NOT NULL,
  "monthly_rent_kes" INTEGER NOT NULL,
  "deposit_kes" INTEGER NOT NULL DEFAULT 0,
  "video_url" TEXT NOT NULL DEFAULT '',
  "thumbnail_url" TEXT NOT NULL DEFAULT '',
  "photo_urls" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "amenities" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "availability_status" TEXT NOT NULL DEFAULT 'available',
  "moderation_status" TEXT NOT NULL DEFAULT 'pending',
  "moderation_note" TEXT NOT NULL DEFAULT '',
  "last_confirmed_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "views_count" INTEGER NOT NULL DEFAULT 0,
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_property_listings_code" ON "property_listings" ("listing_code");
CREATE INDEX IF NOT EXISTS "idx_property_listings_agent" ON "property_listings" ("agent_id");
CREATE INDEX IF NOT EXISTS "idx_property_listings_feed" ON "property_listings" ("moderation_status", "availability_status", "eldoret_area", "unit_type", "monthly_rent_kes");
CREATE INDEX IF NOT EXISTS "idx_property_listings_created" ON "property_listings" ("created_at");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_unit_type'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    -- Single rooms are deliberately NOT a valid unit type on this marketplace.
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_unit_type"
      CHECK ("unit_type" IN ('bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_availability'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_availability"
      CHECK ("availability_status" IN ('available', 'reserved', 'taken'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_moderation'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_moderation"
      CHECK ("moderation_status" IN ('pending', 'live', 'rejected', 'archived'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "house_requests" (
  "id" TEXT PRIMARY KEY,
  "client_name" TEXT NOT NULL DEFAULT '',
  "client_phone" TEXT NOT NULL,
  "unit_type" TEXT NOT NULL DEFAULT '',
  "preferred_areas" TEXT[] NOT NULL DEFAULT '{}',
  "max_budget_kes" INTEGER NOT NULL DEFAULT 0,
  "notes" TEXT NOT NULL DEFAULT '',
  "source" TEXT NOT NULL DEFAULT 'web',
  "listing_code" TEXT NOT NULL DEFAULT '',
  "status" TEXT NOT NULL DEFAULT 'open',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_house_requests_status" ON "house_requests" ("status", "created_at");
CREATE INDEX IF NOT EXISTS "idx_house_requests_phone" ON "house_requests" ("client_phone");
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_house_requests_status'
      AND conrelid = to_regclass('public.house_requests')
  ) THEN
    ALTER TABLE "house_requests"
      ADD CONSTRAINT "chk_house_requests_status"
      CHECK ("status" IN ('open', 'matched', 'closed'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS "whatsapp_inbound_log" (
  "message_id" TEXT PRIMARY KEY,
  "from_phone" TEXT NOT NULL,
  "raw_text" TEXT NOT NULL DEFAULT '',
  "parsed_intent" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "matched_listing_ids" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "reply_status" TEXT NOT NULL DEFAULT 'pending',
  "reply_error" TEXT NOT NULL DEFAULT '',
  "replied_at" TIMESTAMPTZ NULL,
  "received_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_whatsapp_inbound_from" ON "whatsapp_inbound_log" ("from_phone", "received_at");

-- Ambua Nest Realty (Beavon Atambo, +254 722 712 935) is the verified primary
-- agency profile. Seeded against the platform-owner workspace; replayable.
INSERT INTO "marketplace_agents" (
  "id", "agency_id", "user_id", "full_name", "agency_name", "phone", "whatsapp_phone",
  "id_or_brs_ref", "eldoret_areas", "verification_status", "verified_by", "verified_at"
)
SELECT
  'ambua-nest-primary-agent', a."id", '', 'Beavon Atambo', 'Ambua Nest Realty',
  '254722712935', '254722712935', 'PRIMARY-AGENCY',
  ARRAY['Pioneer','Langas','Kapsoya','Racecourse','West Indies','Annex','Elgon View','Kisumu Road','Kimumu','Kahoya','Action','Town/CBD'],
  'verified', 'system', NOW()
FROM "agencies" a
WHERE a."is_platform_owner" = TRUE
ORDER BY a."is_primary" DESC, a."created_at" ASC
LIMIT 1
ON CONFLICT ("id") DO UPDATE
  SET "verification_status" = 'verified',
      "phone" = EXCLUDED."phone",
      "whatsapp_phone" = EXCLUDED."whatsapp_phone",
      "updated_at" = NOW();
