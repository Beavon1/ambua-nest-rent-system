-- 0036 — Listing taken/reopened timestamps + actor + public view counter.
--
-- Additive and replayable. Runtime mirror: the `listing status tracking` block
-- in `src/db/bootstrap.ts`, which is what actually applies the columns on
-- Render. No existing column, index or constraint is altered.
--
-- What changes
--   * `property_listings.taken_at TIMESTAMPTZ NULL` — when the unit was most
--     recently marked taken. NULL while the listing is available/reserved.
--   * `property_listings.reopened_at TIMESTAMPTZ NULL` — when it was last
--     flipped back to available (or reserved) from taken. NULL until the
--     first reopen.
--   * `property_listings.taken_by_actor TEXT NOT NULL DEFAULT ''` — the user
--     id that last marked the listing taken. Blank for historical rows.
--   * `property_listings.reopened_by_actor TEXT NOT NULL DEFAULT ''` — the
--     user id that last flipped it back to available.
--   * `property_listings.status_actor_role TEXT NOT NULL DEFAULT ''` —
--     `owner | admin | assigned_scout` at the moment of the last status flip,
--     so audits and the UI can distinguish which role touched the row.
--   * `property_listings.view_count INTEGER NOT NULL DEFAULT 0` — the public
--     TikTok-style page-view counter shown on catalog cards and detail pages.
--     The column already existed on a different table (plots, see 0032) and
--     was accidentally shadowed in the schema probe; this adds it cleanly to
--     `property_listings` alongside `views_count` (the legacy admin-side
--     counter) without removing the old column.
--
-- Why
--   The previous `mark_taken` / `mark_available` handlers only stamped
--   `last_confirmed_at` / `last_verified_at`, which made it impossible to
--   answer "when did this unit go off-market?" or "who re-listed it?" from
--   the row itself. The new columns make the full history auditable.
--   `view_count` is a separate public counter from `views_count`: the former
--   is the number shown on every public card and is deduped per session;
--   the latter is the admin-side dashboard metric.
--
-- Guardrails
--   * All columns are `ADD COLUMN IF NOT EXISTS`, so the migration is
--     replayable against any existing Render database.
--   * `view_count` is incremented by the `POST /api/public/listings/[code]/view`
--     endpoint with a 60-minute per-visitor session window and a short
--     user-agent / header bot filter; a refresh cannot inflate it past one
--     increment per session per listing.

ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS taken_at TIMESTAMPTZ NULL;
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS reopened_at TIMESTAMPTZ NULL;
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS taken_by_actor TEXT NOT NULL DEFAULT '';
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS reopened_by_actor TEXT NOT NULL DEFAULT '';
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS status_actor_role TEXT NOT NULL DEFAULT '';
ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS view_count INTEGER NOT NULL DEFAULT 0;

CREATE INDEX IF NOT EXISTS idx_property_listings_view_count ON property_listings (view_count);
CREATE INDEX IF NOT EXISTS idx_property_listings_taken_at ON property_listings (taken_at) WHERE taken_at IS NOT NULL;
