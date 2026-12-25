-- ---------------------------------------------------------------------------
-- 0021 — Two-way TikTok integration for the Eldoret video marketplace.
--
-- Additive & replayable: every column add uses IF NOT EXISTS and every CHECK
-- is guarded by a pg_constraint lookup on conname + conrelid. The same DDL is
-- mirrored by the boot-time bootstrap (`src/db/bootstrap.ts`) and
-- `src/db/schema.ts`.
--
--   * marketplace_agents.tiktok_handle   — verified agent's TikTok username,
--                                          stored WITHOUT the leading `@`.
--   * property_listings.tiktok_video_url — canonical
--                                          https://www.tiktok.com/@handle/video/{id}
--                                          (or /video/{id} when no handle is known).
--   * property_listings.tiktok_video_id  — numeric TikTok post id, parsed and
--                                          validated on the server. A listing uses
--                                          EITHER video_url (R2) OR this TikTok
--                                          video, never both.
-- ---------------------------------------------------------------------------

ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "tiktok_handle" TEXT NULL;

ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "tiktok_video_url" TEXT NULL;
ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "tiktok_video_id" TEXT NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_marketplace_agents_tiktok_handle'
      AND conrelid = to_regclass('public.marketplace_agents')
  ) THEN
    -- 2–24 chars: letters, digits, underscore, period. NULL = not connected.
    ALTER TABLE "marketplace_agents"
      ADD CONSTRAINT "chk_marketplace_agents_tiktok_handle"
      CHECK ("tiktok_handle" IS NULL OR "tiktok_handle" ~ '^[A-Za-z0-9._]{2,24}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_tiktok_video_id'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_tiktok_video_id"
      CHECK ("tiktok_video_id" IS NULL OR "tiktok_video_id" ~ '^[0-9]{10,25}$');
  END IF;
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_single_media'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_single_media"
      CHECK (NOT ("video_url" <> '' AND "tiktok_video_id" IS NOT NULL));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS "idx_property_listings_tiktok" ON "property_listings" ("tiktok_video_id") WHERE "tiktok_video_id" IS NOT NULL;
