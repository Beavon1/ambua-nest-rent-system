/**
 * Founder portrait seed (migration 0034).
 *
 * Data-only and additive: no column, index or constraint is added here (0033
 * created `agencies.founder_photo_url`). The shipped portrait lives at
 * `public/images/founder-beavon-atambo.png`, served from the site root as
 * `/images/founder-beavon-atambo.png`.
 *
 * One-time by design: a `schema_meta` marker means an owner who later clears or
 * replaces the portrait in /settings/account is never overruled by the next
 * boot. The UI keeps the BA-initials fallback whenever the URL is empty or the
 * image fails to load.
 *
 * Mirrored in drizzle/0034_founder_portrait.sql.
 */
export const FOUNDER_PORTRAIT_DDL: readonly string[] = [
  `UPDATE agencies
      SET founder_photo_url = '/images/founder-beavon-atambo.png'
    WHERE is_platform_owner = TRUE
      AND (founder_photo_url = '' OR founder_photo_url IS NULL)
      AND NOT EXISTS (
        SELECT 1 FROM schema_meta WHERE key = 'seed_0034_ambua_founder_portrait'
      )`,
  `INSERT INTO schema_meta (key, value, updated_at)
   VALUES ('seed_0034_ambua_founder_portrait', 'done', NOW())
   ON CONFLICT (key) DO NOTHING`,
];
