-- Migration 0025: managed_by indicator, scout ratings & reviews, two-tier client blacklist.
-- Mirrors the savepoint-guarded block in src/db/bootstrap.ts (BOOTSTRAP_VERSION 2026-12-26.3).
-- Additive and idempotent: safe to replay. Apply manually only when the app bootstrap is bypassed.

-- Property management indicator. plots = the agency's property record;
-- property_listings carries its own copy because marketplace listings are not linked to a plot row.
ALTER TABLE plots ADD COLUMN IF NOT EXISTS managed_by TEXT NOT NULL DEFAULT 'AGENT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_plots_managed_by'
      AND conrelid = to_regclass('public.plots')
  ) THEN
    ALTER TABLE plots
      ADD CONSTRAINT chk_plots_managed_by
      CHECK (managed_by IN ('AGENT', 'LANDLORD'));
  END IF;
END $$;

ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS managed_by TEXT NOT NULL DEFAULT 'AGENT';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_managed_by'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE property_listings
      ADD CONSTRAINT chk_property_listings_managed_by
      CHECK (managed_by IN ('AGENT', 'LANDLORD'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_property_listings_managed_by ON property_listings (managed_by, moderation_status);

-- Aggregates kept on the scout profile, recomputed from APPROVED reviews.
ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS rating_avg DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS review_count INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS scout_reviews (
  id TEXT PRIMARY KEY,
  scout_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
  reviewer_name TEXT NOT NULL DEFAULT '',
  contact_ref TEXT NOT NULL DEFAULT '',
  phone_hash TEXT NOT NULL,
  rating INTEGER NOT NULL,
  comment TEXT NOT NULL DEFAULT '',
  verified_match BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'HIDDEN',
  hold_reason TEXT NOT NULL DEFAULT '',
  moderated_by TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_scout_reviews_scout_phone ON scout_reviews (scout_id, phone_hash);
CREATE INDEX IF NOT EXISTS idx_scout_reviews_phone_time ON scout_reviews (phone_hash, created_at);
CREATE INDEX IF NOT EXISTS idx_scout_reviews_scout_status ON scout_reviews (scout_id, status, created_at);

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_scout_reviews_rating'
      AND conrelid = to_regclass('public.scout_reviews')
  ) THEN
    ALTER TABLE scout_reviews
      ADD CONSTRAINT chk_scout_reviews_rating
      CHECK (rating BETWEEN 1 AND 5);
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_scout_reviews_status'
      AND conrelid = to_regclass('public.scout_reviews')
  ) THEN
    ALTER TABLE scout_reviews
      ADD CONSTRAINT chk_scout_reviews_status
      CHECK (status IN ('APPROVED', 'HIDDEN'));
  END IF;
END $$;

-- Two-tier client blacklist. reported_by_scout_id is deliberately not a foreign key:
-- flagged evidence must survive a scout profile being removed.
CREATE TABLE IF NOT EXISTS client_blacklist (
  id TEXT PRIMARY KEY,
  phone_normalized TEXT NOT NULL,
  phone_hash TEXT NOT NULL,
  reason TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  incident_ref TEXT NOT NULL DEFAULT '',
  reported_by_scout_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'PENDING_REVIEW',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  resolved_at TIMESTAMPTZ NULL
);

CREATE INDEX IF NOT EXISTS idx_client_blacklist_phone_status ON client_blacklist (phone_hash, status);
CREATE INDEX IF NOT EXISTS idx_client_blacklist_status_created ON client_blacklist (status, created_at);
CREATE INDEX IF NOT EXISTS idx_client_blacklist_reporter_time ON client_blacklist (reported_by_scout_id, created_at);
-- One open flag per scout per client: a scout cannot stack duplicates.
CREATE UNIQUE INDEX IF NOT EXISTS uq_client_blacklist_pending_reporter ON client_blacklist (phone_hash, reported_by_scout_id) WHERE status = 'PENDING_REVIEW';

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_client_blacklist_reason'
      AND conrelid = to_regclass('public.client_blacklist')
  ) THEN
    ALTER TABLE client_blacklist
      ADD CONSTRAINT chk_client_blacklist_reason
      CHECK (reason IN ('UNPAID_VIEWING_FEE', 'NO_SHOW_CANCELLATION', 'MISBEHAVIOR', 'OTHER'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_client_blacklist_status'
      AND conrelid = to_regclass('public.client_blacklist')
  ) THEN
    ALTER TABLE client_blacklist
      ADD CONSTRAINT chk_client_blacklist_status
      CHECK (status IN ('PENDING_REVIEW', 'ACTIVE', 'DISPUTED', 'CLEARED'));
  END IF;
END $$;
