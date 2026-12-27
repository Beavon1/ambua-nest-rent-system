-- 0029 — Public "Book Viewing" bookings + scout/agent Web Push subscriptions.
-- Additive/replayable. Runtime mirror: src/db/viewing-bookings-ddl.ts
-- (startup bootstrap + lazy repair in src/db/bootstrap.ts).
--
-- A booking holds the temporary "Booked for Viewing" flag for 48 hours
-- (pending/confirmed + expires_at in the future); the listing itself stays
-- availability_status = 'available' so backup inquiries remain open. The
-- partial unique indexes below are the server-side duplicate guard: one
-- active booking per phone per listing, and one primary hold per listing.
-- No fee/Till column exists — this flow never collects a viewing fee.

CREATE TABLE IF NOT EXISTS viewing_bookings (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES property_listings(id) ON DELETE CASCADE,
  listing_code TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
  agency_id TEXT NOT NULL DEFAULT '',
  client_name TEXT NOT NULL,
  client_phone TEXT NOT NULL,
  phone_hmac TEXT NOT NULL DEFAULT '',
  preferred_day_time TEXT NOT NULL DEFAULT '',
  is_backup BOOLEAN NOT NULL DEFAULT FALSE,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'confirmed', 'viewed', 'cancelled', 'expired')),
  expires_at TIMESTAMPTZ NOT NULL,
  notification_status TEXT NOT NULL DEFAULT 'pending',
  notification_channel TEXT NOT NULL DEFAULT '',
  notified_at TIMESTAMPTZ NULL,
  notification_error TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS listing_id TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS listing_code TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS agent_id TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS client_name TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS client_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS phone_hmac TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS preferred_day_time TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS is_backup BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notification_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notification_channel TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ NULL;
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notification_error TEXT NOT NULL DEFAULT '';
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_viewing_bookings_status' AND conrelid = to_regclass('public.viewing_bookings')) THEN
    ALTER TABLE viewing_bookings ADD CONSTRAINT chk_viewing_bookings_status CHECK (status IN ('pending', 'confirmed', 'viewed', 'cancelled', 'expired'));
  END IF;
END $$;

CREATE INDEX IF NOT EXISTS idx_viewing_bookings_agent_status ON viewing_bookings (agent_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_viewing_bookings_listing_status ON viewing_bookings (listing_id, status, created_at);
CREATE INDEX IF NOT EXISTS idx_viewing_bookings_phone ON viewing_bookings (client_phone);
CREATE INDEX IF NOT EXISTS idx_viewing_bookings_expiry ON viewing_bookings (status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_viewing_bookings_active_phone_listing
  ON viewing_bookings (listing_id, client_phone) WHERE status IN ('pending', 'confirmed');
CREATE UNIQUE INDEX IF NOT EXISTS uq_viewing_bookings_active_primary
  ON viewing_bookings (listing_id) WHERE status IN ('pending', 'confirmed') AND is_backup = FALSE;

CREATE TABLE IF NOT EXISTS agent_push_subscriptions (
  endpoint_hash TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  disabled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS endpoint_hash TEXT;
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS agent_id TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS endpoint TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS p256dh TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS auth TEXT NOT NULL DEFAULT '';
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ NULL;
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();

CREATE INDEX IF NOT EXISTS idx_agent_push_subscriptions_agent ON agent_push_subscriptions (agent_id, disabled_at);
