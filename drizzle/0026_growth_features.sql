-- Migration 0026: growth features — request pitches board upgrades, video-first
-- media/visibility/freshness metadata, expanded unit categories, move-in directory.
-- Mirrors the savepoint-guarded block in src/db/bootstrap.ts (BOOTSTRAP_VERSION 2026-12-26.4).
-- Additive and idempotent: safe to replay. Apply manually only when the app bootstrap is bypassed.
-- Legacy lowercase `status` (open/matched/closed -> OPEN/MATCHED/CLOSED in DTOs) and
-- legacy `unit_type` storage values remain valid; new columns sit alongside them.

-- House requests: HMAC phone lookup, estate/budget mirrors, category, expiry, idempotency.
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS phone_hmac TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS estate TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS budget_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS unit_category TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT '';

UPDATE house_requests SET estate = area WHERE estate = '' AND area <> '';
UPDATE house_requests SET budget_kes = GREATEST(budget_max_kes, max_budget_kes) WHERE budget_kes <> GREATEST(budget_max_kes, max_budget_kes);
UPDATE house_requests SET unit_category = CASE unit_type WHEN 'bedsitter' THEN 'BEDSITTER' WHEN '1br' THEN '1BR' WHEN '2br' THEN '2BR' WHEN '3br_plus' THEN '3BR' WHEN 'commercial_shop' THEN 'SHOP' ELSE 'OTHER' END WHERE unit_category = '';
UPDATE house_requests SET expires_at = created_at + INTERVAL '30 days' WHERE expires_at IS NULL;

CREATE INDEX IF NOT EXISTS idx_house_requests_phone_hmac ON house_requests (phone_hmac);
CREATE INDEX IF NOT EXISTS idx_house_requests_expiry ON house_requests (status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_house_requests_idempotency ON house_requests (idempotency_key) WHERE idempotency_key <> '';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_house_requests_unit_category'
      AND conrelid = to_regclass('public.house_requests')
  ) THEN
    ALTER TABLE house_requests
      ADD CONSTRAINT chk_house_requests_unit_category
      CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
  END IF;
END $$;

-- Scout pitch board (spec table name; legacy house_request_responses untouched).
CREATE TABLE IF NOT EXISTS house_request_pitches (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES house_requests(id) ON DELETE CASCADE,
  scout_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
  listing_id TEXT NOT NULL DEFAULT '',
  listing_code TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  idempotency_key TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_house_request_pitches_request ON house_request_pitches (request_id, created_at);
CREATE INDEX IF NOT EXISTS idx_house_request_pitches_scout ON house_request_pitches (scout_id, created_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_house_request_pitches_idempotency ON house_request_pitches (idempotency_key) WHERE idempotency_key <> '';

-- Listings: media kind, TikTok URL mirror, canonical category, visibility, freshness stamp.
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS media_kind TEXT NOT NULL DEFAULT 'IMAGE';
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS tiktok_url TEXT NULL;
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS unit_category TEXT NOT NULL DEFAULT '';
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS visibility_scope TEXT NOT NULL DEFAULT 'PUBLIC';
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS last_verified_at TIMESTAMPTZ NULL;

UPDATE property_listings SET last_verified_at = COALESCE(last_confirmed_at, updated_at, created_at) WHERE last_verified_at IS NULL;
UPDATE property_listings SET unit_category = CASE unit_type WHEN 'bedsitter' THEN 'BEDSITTER' WHEN '1br' THEN '1BR' WHEN '2br' THEN '2BR' WHEN '3br_plus' THEN '3BR' WHEN 'commercial_shop' THEN 'SHOP' ELSE 'OTHER' END WHERE unit_category = '';
UPDATE property_listings SET tiktok_url = tiktok_video_url WHERE tiktok_url IS NULL AND tiktok_video_url IS NOT NULL;
UPDATE property_listings SET media_kind = CASE WHEN video_url <> '' OR tiktok_video_id IS NOT NULL THEN 'VIDEO' ELSE 'IMAGE' END;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_media_kind'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE property_listings
      ADD CONSTRAINT chk_property_listings_media_kind
      CHECK (media_kind IN ('VIDEO', 'IMAGE'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_visibility_scope'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE property_listings
      ADD CONSTRAINT chk_property_listings_visibility_scope
      CHECK (visibility_scope IN ('VERIFIED_SCOUTS', 'PUBLIC', 'PRIVATE'));
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_unit_category'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE property_listings
      ADD CONSTRAINT chk_property_listings_unit_category
      CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_property_listings_visibility_fresh ON property_listings (visibility_scope, moderation_status, last_verified_at);

-- Move-in services directory (v1 plain verified directory; placeholders seeded unverified).
CREATE TABLE IF NOT EXISTS move_in_services (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  category TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  area_coverage TEXT NOT NULL DEFAULT '',
  pricing_note TEXT NOT NULL DEFAULT '',
  verified BOOLEAN NOT NULL DEFAULT FALSE,
  active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_move_in_services_category_active ON move_in_services (category, active, verified);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_move_in_services_category'
      AND conrelid = to_regclass('public.move_in_services')
  ) THEN
    ALTER TABLE move_in_services
      ADD CONSTRAINT chk_move_in_services_category
      CHECK (category IN ('MOVERS', 'CLEANING', 'GAS_WATER', 'PEST_CONTROL', 'WIFI_CCTV'));
  END IF;
END $$;

INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
VALUES ('movein-eld-movers-placeholder', 'Eldoret Movers (Placeholder)', 'MOVERS', '', 'Langas, Pioneer, Kapsoya, Elgon View, Town/CBD', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
VALUES ('movein-eld-cleaning-placeholder', 'Eldoret Cleaning (Placeholder)', 'CLEANING', '', 'Langas, Pioneer, Kapsoya, Elgon View, Town/CBD', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
VALUES ('movein-eld-gaswater-placeholder', 'Gas & Water Delivery (Placeholder)', 'GAS_WATER', '', 'Langas, Pioneer, Kapsoya, Racecourse', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
VALUES ('movein-eld-pest-placeholder', 'Pest Control (Placeholder)', 'PEST_CONTROL', '', 'Eldoret town-wide', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;

INSERT INTO move_in_services (id, name, category, phone, area_coverage, pricing_note, verified, active)
VALUES ('movein-eld-wificctv-placeholder', 'WiFi & CCTV Installation (Placeholder)', 'WIFI_CCTV', '', 'Eldoret town-wide', 'Placeholder — admin to confirm rates before verifying.', FALSE, TRUE)
ON CONFLICT (id) DO NOTHING;
