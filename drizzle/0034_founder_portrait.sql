-- 0034 — Founder portrait for Ambua Nest Realty.
--
-- Additive and replayable. Runtime mirror: src/db/founder-portrait-ddl.ts
-- (startup bootstrap in src/db/bootstrap.ts).
--
-- What changes
--   * `agencies.founder_photo_url` (created in 0033) is seeded once with the
--     shipped portrait `/images/founder-beavon-atambo.png`, served from
--     `public/images/founder-beavon-atambo.png`.
--   * Public pages and the settings card fall back to the founder's initials
--     ("BA") when the URL is empty or the image fails to load, so a missing
--     asset never leaves a broken frame.
--
-- Guardrails
--   * Data only: no column, index or constraint is added, and no ledger,
--     commission (5%–6%), viewing/commitment-fee, receipt or Till 9597373
--     behaviour is touched.
--   * A `schema_meta` marker makes the seed one-time, so an owner who clears or
--     replaces the portrait in /settings/account keeps their choice.

UPDATE agencies
   SET founder_photo_url = '/images/founder-beavon-atambo.png'
 WHERE is_platform_owner = TRUE
   AND (founder_photo_url = '' OR founder_photo_url IS NULL)
   AND NOT EXISTS (
     SELECT 1 FROM schema_meta WHERE key = 'seed_0034_ambua_founder_portrait'
   );

INSERT INTO schema_meta (key, value, updated_at)
VALUES ('seed_0034_ambua_founder_portrait', 'done', NOW())
ON CONFLICT (key) DO NOTHING;
