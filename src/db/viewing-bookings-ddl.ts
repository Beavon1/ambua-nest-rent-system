/**
 * Shared, replayable PostgreSQL DDL for public viewing bookings and
 * scout/agent push subscriptions. Runtime mirror of
 * `drizzle/0029_viewing_bookings.sql`; every statement is idempotent so the
 * startup bootstrap (and the lazy repair below) can replay it safely.
 */
export const VIEWING_BOOKING_DDL = [
  `CREATE TABLE IF NOT EXISTS viewing_bookings (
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
    updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS id TEXT`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS listing_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS listing_code TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS agent_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS agency_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS client_name TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS client_phone TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS phone_hmac TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS preferred_day_time TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS is_backup BOOLEAN NOT NULL DEFAULT FALSE`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending'`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notification_status TEXT NOT NULL DEFAULT 'pending'`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notification_channel TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notified_at TIMESTAMPTZ NULL`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS notification_error TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `ALTER TABLE viewing_bookings ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `DO $$
   BEGIN
     IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_viewing_bookings_status' AND conrelid = to_regclass('public.viewing_bookings')) THEN
       ALTER TABLE viewing_bookings ADD CONSTRAINT chk_viewing_bookings_status CHECK (status IN ('pending', 'confirmed', 'viewed', 'cancelled', 'expired'));
     END IF;
   END $$`,
  `CREATE INDEX IF NOT EXISTS idx_viewing_bookings_agent_status ON viewing_bookings (agent_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_viewing_bookings_listing_status ON viewing_bookings (listing_id, status, created_at)`,
  `CREATE INDEX IF NOT EXISTS idx_viewing_bookings_phone ON viewing_bookings (client_phone)`,
  `CREATE INDEX IF NOT EXISTS idx_viewing_bookings_expiry ON viewing_bookings (status, expires_at)`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_viewing_bookings_active_phone_listing
     ON viewing_bookings (listing_id, client_phone) WHERE status IN ('pending', 'confirmed')`,
  `CREATE UNIQUE INDEX IF NOT EXISTS uq_viewing_bookings_active_primary
     ON viewing_bookings (listing_id) WHERE status IN ('pending', 'confirmed') AND is_backup = FALSE`,
  `CREATE TABLE IF NOT EXISTS agent_push_subscriptions (
    endpoint_hash TEXT PRIMARY KEY,
    agent_id TEXT NOT NULL REFERENCES marketplace_agents(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, disabled_at TIMESTAMPTZ NULL,
    created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW())`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS endpoint_hash TEXT`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS agent_id TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS endpoint TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS p256dh TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS auth TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ NULL`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `ALTER TABLE agent_push_subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()`,
  `CREATE INDEX IF NOT EXISTS idx_agent_push_subscriptions_agent ON agent_push_subscriptions (agent_id, disabled_at)`,
];

/** Cheap catalog probe: one query tells the lazy repair whether DDL is needed. */
export const VIEWING_BOOKING_SCHEMA_PROBE = `
  SELECT ARRAY(
    SELECT expected.name FROM (VALUES
      ('table:viewing_bookings'),
      ('table:agent_push_subscriptions'),
      ('index:uq_viewing_bookings_active_phone_listing'),
      ('index:uq_viewing_bookings_active_primary'),
      ('index:idx_viewing_bookings_agent_status'),
      ('index:idx_agent_push_subscriptions_agent'),
      ('column:viewing_bookings.client_phone'),
      ('column:viewing_bookings.expires_at'),
      ('column:viewing_bookings.is_backup'),
      ('column:agent_push_subscriptions.agent_id')
    ) AS expected(name)
    WHERE
      (expected.name LIKE 'table:%' AND to_regclass('public.' || substr(expected.name, 7)) IS NULL)
      OR (expected.name LIKE 'index:%' AND NOT EXISTS (
        SELECT 1 FROM pg_index i JOIN pg_class c ON c.oid = i.indexrelid
        WHERE c.relname = substr(expected.name, 7) AND i.indisvalid AND i.indisready))
      OR (expected.name LIKE 'column:%' AND NOT EXISTS (
        SELECT 1 FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'public' AND c.relname = split_part(substr(expected.name, 8), '.', 1)
          AND a.attname = split_part(substr(expected.name, 8), '.', 2) AND a.attnum > 0 AND NOT a.attisdropped))
  ) AS missing`;
