-- 0027 — Opt-in client house-match alerts, publication outbox and delivery queue.
-- Additive/replayable; existing requests are never implicitly opted in.

ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS alert_opt_in BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS alert_channels TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS alert_unit_tags TEXT[] NOT NULL DEFAULT '{}'::text[];
CREATE INDEX IF NOT EXISTS idx_house_requests_alerts ON house_requests (alert_opt_in, status, created_at);

-- 0026 introduced 5BR in the application vocabulary but some deployed checks omitted it.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_unit_category' AND conrelid = to_regclass('public.house_requests') AND pg_get_constraintdef(oid) NOT LIKE '%5BR%') THEN
    ALTER TABLE house_requests DROP CONSTRAINT chk_house_requests_unit_category;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_unit_category' AND conrelid = to_regclass('public.house_requests')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT chk_house_requests_unit_category CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', '5BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_property_listings_unit_category' AND conrelid = to_regclass('public.property_listings') AND pg_get_constraintdef(oid) NOT LIKE '%5BR%') THEN
    ALTER TABLE property_listings DROP CONSTRAINT chk_property_listings_unit_category;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_property_listings_unit_category' AND conrelid = to_regclass('public.property_listings')) THEN
    ALTER TABLE property_listings ADD CONSTRAINT chk_property_listings_unit_category CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', '5BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS house_alert_clients (
  client_key TEXT PRIMARY KEY,
  phone TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  channels TEXT[] NOT NULL DEFAULT '{}'::text[],
  last_sent_at TIMESTAMPTZ NULL,
  sent_day TEXT NOT NULL DEFAULT '',
  sent_count INTEGER NOT NULL DEFAULT 0,
  dispatch_lease_until TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS house_alert_tokens (
  token_hash TEXT PRIMARY KEY,
  client_key TEXT NOT NULL REFERENCES house_alert_clients(client_key) ON DELETE CASCADE,
  request_id TEXT NULL REFERENCES house_requests(id) ON DELETE SET NULL,
  expires_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_house_alert_tokens_client ON house_alert_tokens (client_key, expires_at);

CREATE TABLE IF NOT EXISTS house_alert_push_subscriptions (
  endpoint_hash TEXT PRIMARY KEY,
  client_key TEXT NOT NULL REFERENCES house_alert_clients(client_key) ON DELETE CASCADE,
  endpoint TEXT NOT NULL,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  disabled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_house_alert_push_client ON house_alert_push_subscriptions (client_key, disabled_at);

CREATE TABLE IF NOT EXISTS house_alert_listing_events (
  id TEXT PRIMARY KEY,
  listing_id TEXT NOT NULL REFERENCES property_listings(id) ON DELETE CASCADE,
  event_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  processed_at TIMESTAMPTZ NULL,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_house_alert_events_pending ON house_alert_listing_events (processed_at, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_house_alert_events_listing ON house_alert_listing_events (listing_id, event_at);

CREATE TABLE IF NOT EXISTS house_alert_deliveries (
  id TEXT PRIMARY KEY,
  client_key TEXT NOT NULL REFERENCES house_alert_clients(client_key) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES property_listings(id) ON DELETE CASCADE,
  request_id TEXT NULL REFERENCES house_requests(id) ON DELETE SET NULL,
  event_at TIMESTAMPTZ NOT NULL,
  channels TEXT[] NOT NULL DEFAULT '{}'::text[],
  status TEXT NOT NULL DEFAULT 'pending',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  locked_until TIMESTAMPTZ NULL,
  sent_channel TEXT NOT NULL DEFAULT '',
  provider_id TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '',
  sent_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_house_alert_delivery_client_listing ON house_alert_deliveries (client_key, listing_id);
CREATE INDEX IF NOT EXISTS idx_house_alert_deliveries_pending ON house_alert_deliveries (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_house_alert_deliveries_client ON house_alert_deliveries (client_key, status);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_alert_clients_status' AND conrelid = to_regclass('public.house_alert_clients')) THEN
    ALTER TABLE house_alert_clients ADD CONSTRAINT chk_house_alert_clients_status CHECK (status IN ('active', 'paused', 'unsubscribed'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_alert_deliveries_status' AND conrelid = to_regclass('public.house_alert_deliveries')) THEN
    ALTER TABLE house_alert_deliveries ADD CONSTRAINT chk_house_alert_deliveries_status CHECK (status IN ('pending', 'sent', 'failed', 'cancelled'));
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_alert_tags' AND conrelid = to_regclass('public.house_requests')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT chk_house_requests_alert_tags CHECK (alert_unit_tags <@ ARRAY['BEDSITTER','1BR','2BR','3BR','4BR','5BR','OWN_COMPOUND','SHOP']::text[]);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_alert_channels' AND conrelid = to_regclass('public.house_requests')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT chk_house_requests_alert_channels CHECK (alert_channels <@ ARRAY['web_push','whatsapp','sms']::text[] AND (NOT alert_opt_in OR (cardinality(alert_channels) > 0 AND cardinality(alert_unit_tags) > 0)));
  END IF;
END $$;

-- Capture public availability transitions, not edits/reconfirmations. Agent verification
-- is captured separately because an already-live row may have been written while pending.
CREATE OR REPLACE FUNCTION house_alert_capture_listing() RETURNS trigger AS $$
BEGIN
  IF NEW.moderation_status = 'live' AND NEW.availability_status = 'available'
     AND COALESCE(NULLIF(NEW.visibility_scope, ''), 'PUBLIC') = 'PUBLIC' AND NEW.audit_status <> 'blocked'
     AND (TG_OP = 'INSERT' OR OLD.moderation_status <> 'live' OR OLD.availability_status <> 'available'
          OR COALESCE(NULLIF(OLD.visibility_scope, ''), 'PUBLIC') <> 'PUBLIC' OR OLD.audit_status = 'blocked') THEN
    INSERT INTO house_alert_listing_events (id, listing_id, event_at)
    VALUES ('hae_' || md5(random()::text || clock_timestamp()::text), NEW.id, clock_timestamp());
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_house_alert_listing ON property_listings;
CREATE TRIGGER trg_house_alert_listing AFTER INSERT OR UPDATE OF moderation_status, availability_status, visibility_scope, audit_status ON property_listings
FOR EACH ROW EXECUTE FUNCTION house_alert_capture_listing();

CREATE OR REPLACE FUNCTION house_alert_capture_agent() RETURNS trigger AS $$
BEGIN
  IF NEW.verification_status = 'verified' AND (TG_OP = 'INSERT' OR OLD.verification_status <> 'verified') THEN
    INSERT INTO house_alert_listing_events (id, listing_id, event_at)
    SELECT 'hae_' || md5(random()::text || clock_timestamp()::text || l.id), l.id, clock_timestamp()
    FROM property_listings l
    WHERE l.agent_id = NEW.id AND l.moderation_status = 'live' AND l.availability_status = 'available'
      AND COALESCE(NULLIF(l.visibility_scope, ''), 'PUBLIC') = 'PUBLIC' AND l.audit_status <> 'blocked';
  END IF;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;
DROP TRIGGER IF EXISTS trg_house_alert_agent ON marketplace_agents;
CREATE TRIGGER trg_house_alert_agent AFTER INSERT OR UPDATE OF verification_status ON marketplace_agents
FOR EACH ROW EXECUTE FUNCTION house_alert_capture_agent();
