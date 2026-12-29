/**
 * Split payment rails + founder profile DDL (migration 0033).
 *
 * Mirrors drizzle/0033_split_rails_founder_profile.sql. Executed by the startup
 * bootstrap transaction and by the targeted lazy repair
 * (`ensureSplitRailsSchema`).
 *
 * Additive + idempotent only:
 *  - every added column is ADD COLUMN IF NOT EXISTS,
 *  - every backfill only touches rows where the column is still empty,
 *  - no existing till, commission, viewing/commitment-fee or receipt column is
 *    altered — M-Pesa Till 9597373 and the 5%–6% commission engine are
 *    untouched.
 *
 * What the columns mean
 *
 *   Rent rail (`rent_paybill` / `rent_till` / `rent_account_name`)
 *     Where RENT goes. On a direct-to-landlord property this is the landlord's
 *     own Paybill/Till; on an agency-collected property the agency's own
 *     receiving rail keeps winning, so a seeded landlord Paybill can never
 *     capture agency-collected rent.
 *
 *   Penalty rail (`penalty_till` / `penalty_paybill` / `penalty_account_name`)
 *     Where late penalties, viewing/commitment fees and other agency charges go
 *     — Ambua Nest Realty's Buy Goods Till 9597373 (registered under Beavon
 *     Atambo). Independent of who collects the rent.
 *
 *   Founder profile
 *     The public "About Ambua Nest Realty & Meet the Founder" block, editable
 *     from /settings/account and rendered on the landing / houses pages.
 */
export const SPLIT_RAILS_DDL: readonly string[] = [
  // -------------------------------------------------------------------------
  // 1. Workspace (agency) split rails.
  // -------------------------------------------------------------------------
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_paybill TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_till TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS rent_account_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS penalty_till TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS penalty_paybill TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS penalty_account_name TEXT NOT NULL DEFAULT ''`,

  // -------------------------------------------------------------------------
  // 2. Per-property overrides (`''` = inherit the workspace rail).
  // -------------------------------------------------------------------------
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_paybill TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_till TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS rent_account_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS penalty_till TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS penalty_paybill TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE plots ADD COLUMN IF NOT EXISTS penalty_account_name TEXT NOT NULL DEFAULT ''`,

  // -------------------------------------------------------------------------
  // 3. Founder & agency profile.
  // -------------------------------------------------------------------------
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_title TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_bio TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS founder_photo_url TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS city_county TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agencies ADD COLUMN IF NOT EXISTS social_links JSONB NOT NULL DEFAULT '[]'::jsonb`,

  // -------------------------------------------------------------------------
  // 4. Seeds — Ambua Nest Realty only, and only once.
  //
  //    Rent: Paybill 100400 · Account benom (the direct-to-landlord rail).
  //    Penalties / agency fees: Till 9597373 (registered under Beavon Atambo).
  //
  //    A `schema_meta` marker makes each seed strictly one-time, so an owner who
  //    deliberately clears a rail is never overruled by the next boot.
  // -------------------------------------------------------------------------
  `UPDATE agencies
      SET rent_paybill = CASE WHEN rent_paybill = '' THEN '100400' ELSE rent_paybill END,
          rent_account_name = CASE WHEN rent_account_name = '' THEN 'benom' ELSE rent_account_name END,
          penalty_till = CASE WHEN penalty_till = '' THEN '9597373' ELSE penalty_till END,
          penalty_account_name = CASE WHEN penalty_account_name = '' THEN 'Beavon Atambo' ELSE penalty_account_name END
    WHERE is_platform_owner = TRUE
      AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_rails')`,

  `UPDATE plots p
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
      AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_rails')`,

  `UPDATE agencies
      SET founder_name = 'Beavon Atambo',
          founder_title = 'Founder & CEO (Chief)',
          city_county = 'Eldoret, Uasin Gishu County, Kenya',
          founder_bio = 'Beavon Atambo is the Founder & CEO of Ambua Nest Realty, an Eldoret-based real estate and property management firm serving Uasin Gishu County. Known locally as Chief, Beavon built Ambua Nest Realty to eliminate fake listings, unverified agents, and messy manual rent records—combining on-the-ground property verification across Eldoret neighborhoods with transparent digital accounting, stamped receipts, and live landlord portals. Beyond real estate, Beavon is an active Uasin Gishu County Scout and a graduate of the Tatawwar SDG + Innovation program. Direct agency desk: 0722712935 | Official M-Pesa Till: 9597373 (registered under Beavon Atambo).'
    WHERE is_platform_owner = TRUE
      AND founder_name = ''
      AND founder_bio = ''
      AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_profile')`,

  `UPDATE agencies
      SET social_links = '[
            {"platform": "tiktok", "label": "Explore Eldoret", "url": "https://www.tiktok.com/@exploreeldoret"},
            {"platform": "tiktok", "label": "Just Chief KE", "url": "https://www.tiktok.com/@justchief.ke"},
            {"platform": "facebook", "label": "Eldoret House Finder", "url": "https://www.facebook.com/eldorethousefinder"}
          ]'::jsonb
    WHERE is_platform_owner = TRUE
      AND (social_links IS NULL OR social_links = '[]'::jsonb)
      AND NOT EXISTS (SELECT 1 FROM schema_meta WHERE key = 'seed_0033_ambua_profile')`,

  `INSERT INTO schema_meta (key, value, updated_at)
   VALUES ('seed_0033_ambua_rails', 'done', NOW())
   ON CONFLICT (key) DO NOTHING`,

  `INSERT INTO schema_meta (key, value, updated_at)
   VALUES ('seed_0033_ambua_profile', 'done', NOW())
   ON CONFLICT (key) DO NOTHING`,
];

/**
 * TRUE only on a split-rail-aware database. Used by the lazy repair so a cold
 * start can heal a half-applied migration without replaying every seed.
 */
export const SPLIT_RAILS_SCHEMA_PROBE = `
  SELECT array_remove(ARRAY[
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'rent_paybill'
    ) THEN 'agencies.rent_paybill' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'penalty_till'
    ) THEN 'agencies.penalty_till' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'founder_name'
    ) THEN 'agencies.founder_name' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'agencies'
        AND column_name = 'social_links'
    ) THEN 'agencies.social_links' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plots'
        AND column_name = 'rent_paybill'
    ) THEN 'plots.rent_paybill' END,
    CASE WHEN NOT EXISTS (
      SELECT 1 FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'plots'
        AND column_name = 'penalty_till'
    ) THEN 'plots.penalty_till' END
  ]) AS missing
`;
