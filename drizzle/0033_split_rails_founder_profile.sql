-- 0033 — Split Rent vs Penalty/Agency payment rails + Founder & Agency Profile.
--
-- Additive and replayable. Runtime mirror: src/db/split-rails-ddl.ts
-- (startup bootstrap + targeted lazy repair in src/db/bootstrap.ts).
--
-- What changes
--   * `agencies` — two independent rail pairs plus the public founder profile:
--       rent_paybill / rent_till / rent_account_name      (where RENT goes)
--       penalty_till / penalty_paybill / penalty_account_name
--                                                         (penalties, viewing /
--                                                          commitment fees, agency
--                                                          charges)
--       founder_name, founder_title, founder_bio,
--       founder_photo_url, city_county, social_links (JSONB)
--   * `plots`    — the same two rail pairs as optional `''`-means-inherit
--                  overrides, so one landlord can collect rent into their own
--                  Paybill while penalties still go to the agency Till.
--
-- Rails, not ledger maths
--   * No ledger, commission (5%–6%), viewing/commitment-fee, receipt or Till
--     column is altered. These columns only decide which M-Pesa destination is
--     *printed* in WhatsApp AI replies, prompts and tenant instructions.
--   * M-Pesa Buy Goods Till 9597373 (registered under Beavon Atambo) stays the
--     platform's penalty / agency-charge rail.
--
-- Seeds (Ambua Nest Realty only, once — guarded by schema_meta markers)
--   * Rent: Paybill 100400 · Account benom, on the direct-to-landlord plots
--     (e.g. Benedict Nyatangi's three plots) and as the workspace default.
--   * Penalties / agency fees: Till 9597373 · Beavon Atambo.
--   * Founder profile: Beavon Atambo · Founder & CEO (Chief) · Eldoret, Uasin
--     Gishu County, Kenya, with the profile bio and the three social accounts.

-- ---------------------------------------------------------------------------
-- 1. Workspace (agency) split rails
-- ---------------------------------------------------------------------------
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_paybill TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_till TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_account_name TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS penalty_till TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS penalty_paybill TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS penalty_account_name TEXT NOT NULL DEFAULT '';

-- ---------------------------------------------------------------------------
-- 2. Per-property overrides ('' = inherit the workspace rail)
-- ---------------------------------------------------------------------------
ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_paybill TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_till TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_account_name TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS penalty_till TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS penalty_paybill TEXT NOT NULL DEFAULT '';
ALTER TABLE plots ADD COLUMN IF NOT EXISTS penalty_account_name TEXT NOT NULL DEFAULT '';

-- ---------------------------------------------------------------------------
-- 3. Founder & agency profile
-- ---------------------------------------------------------------------------
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_name TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_title TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_bio TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_photo_url TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS city_county TEXT NOT NULL DEFAULT '';
ALTER TABLE agencies ADD COLUMN IF NOT EXISTS social_links JSONB NOT NULL DEFAULT '[]'::jsonb;

-- ---------------------------------------------------------------------------
-- 4. Seeds — Ambua Nest Realty only, once
-- ---------------------------------------------------------------------------
UPDATE agencies
   SET rent_paybill = CASE WHEN rent_paybill = '' THEN '100400' ELSE rent_paybill END,
       rent_account_name = CASE WHEN rent_account_name = '' THEN 'benom' ELSE rent_account_name END,
       penalty_till = CASE WHEN penalty_till = '' THEN '9597373' ELSE penalty_till END,
       penalty_account_name = CASE WHEN penalty_account_name = '' THEN 'Beavon Atambo' ELSE penalty_account_name END
 WHERE is_platform_owner = TRUE
   AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_rails');

UPDATE plots p
   SET rent_paybill = '100400',
       rent_account_name = 'benom',
       landlord_paybill = CASE
         WHEN p.landlord_paybill = '' THEN '100400'
         ELSE p.landlord_paybill
       END
  FROM agencies a
 WHERE a.id = p.agency_id
   AND a.is_platform_owner = TRUE
   AND p.rent_paybill = ''
   AND p.rent_till = ''
   AND (
     COALESCE(p.rent_collection_mode, '') = 'direct_to_landlord'
     OR p.collection_mode = 'direct_to_landlord'
   )
   AND (
     lower(p.landlord_name) LIKE '%nyatangi%'
     OR p.landlord_paybill = '100400'
   )
   AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_rails');

UPDATE agencies
   SET founder_name = 'Beavon Atambo',
       founder_title = 'Founder & CEO (Chief)',
       city_county = 'Eldoret, Uasin Gishu County, Kenya',
       founder_bio = 'Beavon Atambo is the Founder & CEO of Ambua Nest Realty, an Eldoret-based real estate and property management firm serving Uasin Gishu County. Known locally as Chief, Beavon built Ambua Nest Realty to eliminate fake listings, unverified agents, and messy manual rent records—combining on-the-ground property verification across Eldoret neighborhoods with transparent digital accounting, stamped receipts, and live landlord portals. Beyond real estate, Beavon is an active Uasin Gishu County Scout and a graduate of the Tatawwar SDG + Innovation program. Direct agency desk: 0722712935 | Official M-Pesa Till: 9597373 (registered under Beavon Atambo).'
 WHERE is_platform_owner = TRUE
   AND founder_name = ''
   AND founder_bio = ''
   AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_profile');

UPDATE agencies
   SET social_links = '[
         {"platform": "tiktok", "label": "Explore Eldoret", "url": "https://www.tiktok.com/@exploreeldoret"},
         {"platform": "tiktok", "label": "Just Chief KE", "url": "https://www.tiktok.com/@justchief.ke"},
         {"platform": "facebook", "label": "Eldoret House Finder", "url": "https://www.facebook.com/eldorethousefinder"}
       ]'::jsonb
 WHERE is_platform_owner = TRUE
   AND (social_links IS NULL OR social_links = '[]'::jsonb)
   AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_profile');

INSERT INTO schema_meta (key, value, updated_at)
VALUES ('seed_0033_ambua_rails', 'done', NOW())
ON CONFLICT (key) DO NOTHING;

INSERT INTO schema_meta (key, value, updated_at)
VALUES ('seed_0033_ambua_profile', 'done', NOW())
ON CONFLICT (key) DO NOTHING;
