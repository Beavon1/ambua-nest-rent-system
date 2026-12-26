-- 0028 — Repair partial public house-request/alert schema and keep 0027 data.
-- Runtime mirrors: src/db/house-alert-ddl.ts (startup + targeted lazy repair).
-- Additive and replayable; legacy/WhatsApp requests are never implicitly opted in.

CREATE TABLE IF NOT EXISTS house_requests (
  id TEXT PRIMARY KEY, client_name TEXT NOT NULL DEFAULT '', client_phone TEXT NOT NULL, unit_type TEXT NOT NULL DEFAULT '',
  preferred_areas TEXT[] NOT NULL DEFAULT '{}'::text[], max_budget_kes INTEGER NOT NULL DEFAULT 0, notes TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'web', listing_code TEXT NOT NULL DEFAULT '', status TEXT NOT NULL DEFAULT 'open', created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS id TEXT;
UPDATE house_requests SET id = 'hreq_' || md5(random()::text || clock_timestamp()::text || ctid::text) WHERE id IS NULL;
ALTER TABLE house_requests ALTER COLUMN id SET NOT NULL;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS client_name TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS client_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS unit_type TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS max_budget_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS notes TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS source TEXT NOT NULL DEFAULT 'web';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS listing_code TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'open';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS request_code TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS area TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS estate TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS unit_category TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS requester_phone TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS phone_hmac TEXT NOT NULL DEFAULT '';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS budget_max_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS budget_kes INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NULL;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS idempotency_key TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS property_listings ADD COLUMN IF NOT EXISTS unit_category TEXT NOT NULL DEFAULT '';
ALTER TABLE IF EXISTS property_listings ADD COLUMN IF NOT EXISTS visibility_scope TEXT NOT NULL DEFAULT 'PUBLIC';
ALTER TABLE IF EXISTS property_listings ADD COLUMN IF NOT EXISTS audit_status TEXT NOT NULL DEFAULT 'clean';
ALTER TABLE IF EXISTS marketplace_agents ADD COLUMN IF NOT EXISTS verification_status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS preferred_areas TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE house_requests ALTER COLUMN preferred_areas SET DEFAULT '{}'::text[];
UPDATE house_requests SET preferred_areas = '{}'::text[] WHERE preferred_areas IS NULL;
ALTER TABLE house_requests ALTER COLUMN preferred_areas SET NOT NULL;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS alert_opt_in BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE house_requests ALTER COLUMN alert_opt_in SET DEFAULT FALSE;
UPDATE house_requests SET alert_opt_in = FALSE WHERE alert_opt_in IS NULL;
ALTER TABLE house_requests ALTER COLUMN alert_opt_in SET NOT NULL;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS alert_channels TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE house_requests ALTER COLUMN alert_channels SET DEFAULT '{}'::text[];
UPDATE house_requests SET alert_channels = '{}'::text[] WHERE alert_channels IS NULL;
ALTER TABLE house_requests ALTER COLUMN alert_channels SET NOT NULL;
ALTER TABLE house_requests ADD COLUMN IF NOT EXISTS alert_unit_tags TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE house_requests ALTER COLUMN alert_unit_tags SET DEFAULT '{}'::text[];
UPDATE house_requests SET alert_unit_tags = '{}'::text[] WHERE alert_unit_tags IS NULL;
ALTER TABLE house_requests ALTER COLUMN alert_unit_tags SET NOT NULL;
CREATE INDEX IF NOT EXISTS idx_house_requests_alerts ON house_requests (alert_opt_in, status, created_at);
CREATE INDEX IF NOT EXISTS idx_house_requests_status ON house_requests(status, created_at);
CREATE INDEX IF NOT EXISTS idx_house_requests_phone ON house_requests(client_phone);
CREATE INDEX IF NOT EXISTS idx_house_requests_status_area_unit ON house_requests(status, area, unit_type);
CREATE UNIQUE INDEX IF NOT EXISTS uq_house_requests_code ON house_requests(request_code) WHERE request_code <> '';
CREATE INDEX IF NOT EXISTS idx_house_requests_phone_hmac ON house_requests(phone_hmac);
CREATE INDEX IF NOT EXISTS idx_house_requests_expiry ON house_requests(status, expires_at);
CREATE UNIQUE INDEX IF NOT EXISTS uq_house_requests_idempotency ON house_requests(idempotency_key) WHERE idempotency_key <> '';
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_requests') AND (conname = 'house_requests_pkey' OR contype = 'p')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT house_requests_pkey PRIMARY KEY (id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_status' AND conrelid = to_regclass('public.house_requests')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT chk_house_requests_status CHECK (status IN ('open', 'matched', 'closed'));
  END IF;
END $$;

-- The sentinel is stored exactly once and never copied into the legacy area field.
UPDATE house_requests SET preferred_areas = ARRAY[CASE WHEN lower(regexp_replace(COALESCE(NULLIF(area, ''), estate), '[^a-z0-9]', '', 'g')) IN ('all', 'allareas', 'alleldoretareas', 'allestates', 'allcorridors', 'anywhere', 'anyarea', 'anyareas', 'any') THEN 'all' ELSE COALESCE(NULLIF(area, ''), estate) END]
WHERE COALESCE(cardinality(preferred_areas), 0) = 0 AND COALESCE(NULLIF(area, ''), estate, '') <> '';
UPDATE house_requests SET preferred_areas = ARRAY['all']::text[]
WHERE EXISTS (SELECT 1 FROM unnest(preferred_areas) AS a(value) WHERE lower(regexp_replace(a.value, '[^a-z0-9]', '', 'g')) IN ('all', 'allareas', 'alleldoretareas', 'allestates', 'allcorridors', 'anywhere', 'anyarea', 'anyareas', 'any'))
  AND preferred_areas IS DISTINCT FROM ARRAY['all']::text[];
UPDATE house_requests SET area = '' WHERE preferred_areas = ARRAY['all']::text[] AND lower(regexp_replace(area, '[^a-z0-9]', '', 'g')) IN ('all', 'allareas', 'alleldoretareas', 'allestates', 'allcorridors', 'anywhere', 'anyarea', 'anyareas', 'any');
UPDATE house_requests SET estate = '' WHERE preferred_areas = ARRAY['all']::text[] AND lower(regexp_replace(estate, '[^a-z0-9]', '', 'g')) IN ('all', 'allareas', 'alleldoretareas', 'allestates', 'allcorridors', 'anywhere', 'anyarea', 'anyareas', 'any');

CREATE TABLE IF NOT EXISTS house_alert_clients (
  client_key TEXT PRIMARY KEY, phone TEXT NOT NULL, status TEXT NOT NULL DEFAULT 'active', channels TEXT[] NOT NULL DEFAULT '{}'::text[],
  last_sent_at TIMESTAMPTZ NULL, sent_day TEXT NOT NULL DEFAULT '', sent_count INTEGER NOT NULL DEFAULT 0, dispatch_lease_until TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS client_key TEXT;
ALTER TABLE house_alert_clients ALTER COLUMN client_key SET NOT NULL;
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS phone TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'active';
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS channels TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS last_sent_at TIMESTAMPTZ NULL;
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS sent_day TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS sent_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS dispatch_lease_until TIMESTAMPTZ NULL;
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_clients ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_clients') AND (conname = 'house_alert_clients_pkey' OR contype = 'p')) THEN
    ALTER TABLE house_alert_clients ADD CONSTRAINT house_alert_clients_pkey PRIMARY KEY (client_key);
  END IF;
END $$;
CREATE TABLE IF NOT EXISTS house_alert_tokens (
  token_hash TEXT PRIMARY KEY, client_key TEXT NOT NULL REFERENCES house_alert_clients(client_key) ON DELETE CASCADE,
  request_id TEXT NULL REFERENCES house_requests(id) ON DELETE SET NULL, expires_at TIMESTAMPTZ NOT NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE house_alert_tokens ADD COLUMN IF NOT EXISTS token_hash TEXT;
ALTER TABLE house_alert_tokens ALTER COLUMN token_hash SET NOT NULL;
ALTER TABLE house_alert_tokens ADD COLUMN IF NOT EXISTS client_key TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_tokens ADD COLUMN IF NOT EXISTS request_id TEXT NULL;
ALTER TABLE house_alert_tokens ADD COLUMN IF NOT EXISTS expires_at TIMESTAMPTZ NOT NULL DEFAULT NOW() + INTERVAL '365 days';
ALTER TABLE house_alert_tokens ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_house_alert_tokens_client ON house_alert_tokens (client_key, expires_at);

CREATE TABLE IF NOT EXISTS house_alert_subscriptions (
  endpoint_hash TEXT PRIMARY KEY, client_key TEXT NOT NULL REFERENCES house_alert_clients(client_key) ON DELETE CASCADE,
  endpoint TEXT NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL, disabled_at TIMESTAMPTZ NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS endpoint_hash TEXT;
ALTER TABLE house_alert_subscriptions ALTER COLUMN endpoint_hash SET NOT NULL;
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS client_key TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS endpoint TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS p256dh TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS auth TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS disabled_at TIMESTAMPTZ NULL;
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_subscriptions ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE INDEX IF NOT EXISTS idx_house_alert_subscriptions_client ON house_alert_subscriptions (client_key, disabled_at);

CREATE TABLE IF NOT EXISTS house_alert_outbox (
  id TEXT PRIMARY KEY, listing_id TEXT NOT NULL REFERENCES property_listings(id) ON DELETE CASCADE,
  event_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), processed_at TIMESTAMPTZ NULL, next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  attempts INTEGER NOT NULL DEFAULT 0, last_error TEXT NOT NULL DEFAULT ''
);
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE house_alert_outbox ALTER COLUMN id SET NOT NULL;
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS listing_id TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS event_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS processed_at TIMESTAMPTZ NULL;
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_alert_outbox ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_house_alert_outbox_pending ON house_alert_outbox (processed_at, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_house_alert_outbox_listing ON house_alert_outbox (listing_id, event_at);

CREATE TABLE IF NOT EXISTS house_alert_deliveries (
  id TEXT PRIMARY KEY, client_key TEXT NOT NULL REFERENCES house_alert_clients(client_key) ON DELETE CASCADE,
  listing_id TEXT NOT NULL REFERENCES property_listings(id) ON DELETE CASCADE, request_id TEXT NULL REFERENCES house_requests(id) ON DELETE SET NULL,
  event_at TIMESTAMPTZ NOT NULL, channels TEXT[] NOT NULL DEFAULT '{}'::text[], status TEXT NOT NULL DEFAULT 'pending', attempts INTEGER NOT NULL DEFAULT 0,
  next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), locked_until TIMESTAMPTZ NULL, sent_channel TEXT NOT NULL DEFAULT '', provider_id TEXT NOT NULL DEFAULT '',
  last_error TEXT NOT NULL DEFAULT '', sent_at TIMESTAMPTZ NULL, created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(), updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS id TEXT;
ALTER TABLE house_alert_deliveries ALTER COLUMN id SET NOT NULL;
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS client_key TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS listing_id TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS request_id TEXT NULL;
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS event_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS channels TEXT[] NOT NULL DEFAULT '{}'::text[];
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS status TEXT NOT NULL DEFAULT 'pending';
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS attempts INTEGER NOT NULL DEFAULT 0;
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS next_attempt_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS locked_until TIMESTAMPTZ NULL;
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS sent_channel TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS provider_id TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS last_error TEXT NOT NULL DEFAULT '';
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS sent_at TIMESTAMPTZ NULL;
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS created_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
ALTER TABLE house_alert_deliveries ADD COLUMN IF NOT EXISTS updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW();
CREATE UNIQUE INDEX IF NOT EXISTS uq_house_alert_delivery_client_listing ON house_alert_deliveries (client_key, listing_id);
CREATE INDEX IF NOT EXISTS idx_house_alert_deliveries_pending ON house_alert_deliveries (status, next_attempt_at);
CREATE INDEX IF NOT EXISTS idx_house_alert_deliveries_client ON house_alert_deliveries (client_key, status);

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_tokens') AND (conname = 'house_alert_tokens_pkey' OR contype = 'p')) THEN
    ALTER TABLE house_alert_tokens ADD CONSTRAINT house_alert_tokens_pkey PRIMARY KEY (token_hash);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_subscriptions') AND (conname = 'house_alert_subscriptions_pkey' OR contype = 'p')) THEN
    ALTER TABLE house_alert_subscriptions ADD CONSTRAINT house_alert_subscriptions_pkey PRIMARY KEY (endpoint_hash);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_outbox') AND (conname = 'house_alert_outbox_pkey' OR contype = 'p')) THEN
    ALTER TABLE house_alert_outbox ADD CONSTRAINT house_alert_outbox_pkey PRIMARY KEY (id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_deliveries') AND (conname = 'house_alert_deliveries_pkey' OR contype = 'p')) THEN
    ALTER TABLE house_alert_deliveries ADD CONSTRAINT house_alert_deliveries_pkey PRIMARY KEY (id);
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_tokens') AND (conname = 'house_alert_tokens_client_key_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.house_alert_clients') AND confdeltype = 'c' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_tokens') AND attname = 'client_key')])) ) THEN
    ALTER TABLE house_alert_tokens ADD CONSTRAINT house_alert_tokens_client_key_fkey FOREIGN KEY (client_key) REFERENCES house_alert_clients(client_key) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_tokens') AND (conname = 'house_alert_tokens_request_id_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.house_requests') AND confdeltype = 'n' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_tokens') AND attname = 'request_id')])) ) THEN
    ALTER TABLE house_alert_tokens ADD CONSTRAINT house_alert_tokens_request_id_fkey FOREIGN KEY (request_id) REFERENCES house_requests(id) ON DELETE SET NULL;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_subscriptions') AND (conname = 'house_alert_subscriptions_client_key_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.house_alert_clients') AND confdeltype = 'c' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_subscriptions') AND attname = 'client_key')])) ) THEN
    ALTER TABLE house_alert_subscriptions ADD CONSTRAINT house_alert_subscriptions_client_key_fkey FOREIGN KEY (client_key) REFERENCES house_alert_clients(client_key) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_outbox') AND (conname = 'house_alert_outbox_listing_id_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.property_listings') AND confdeltype = 'c' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_outbox') AND attname = 'listing_id')])) ) THEN
    ALTER TABLE house_alert_outbox ADD CONSTRAINT house_alert_outbox_listing_id_fkey FOREIGN KEY (listing_id) REFERENCES property_listings(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_deliveries') AND (conname = 'house_alert_deliveries_client_key_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.house_alert_clients') AND confdeltype = 'c' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_deliveries') AND attname = 'client_key')])) ) THEN
    ALTER TABLE house_alert_deliveries ADD CONSTRAINT house_alert_deliveries_client_key_fkey FOREIGN KEY (client_key) REFERENCES house_alert_clients(client_key) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_deliveries') AND (conname = 'house_alert_deliveries_listing_id_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.property_listings') AND confdeltype = 'c' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_deliveries') AND attname = 'listing_id')])) ) THEN
    ALTER TABLE house_alert_deliveries ADD CONSTRAINT house_alert_deliveries_listing_id_fkey FOREIGN KEY (listing_id) REFERENCES property_listings(id) ON DELETE CASCADE;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = to_regclass('public.house_alert_deliveries') AND (conname = 'house_alert_deliveries_request_id_fkey' OR (contype = 'f' AND confrelid = to_regclass('public.house_requests') AND confdeltype = 'n' AND conkey = ARRAY[(SELECT attnum FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_deliveries') AND attname = 'request_id')])) ) THEN
    ALTER TABLE house_alert_deliveries ADD CONSTRAINT house_alert_deliveries_request_id_fkey FOREIGN KEY (request_id) REFERENCES house_requests(id) ON DELETE SET NULL;
  END IF;
END $$;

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
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_property_listings_unit_category' AND conrelid = to_regclass('public.property_listings')) AND to_regclass('public.property_listings') IS NOT NULL THEN
    ALTER TABLE property_listings ADD CONSTRAINT chk_property_listings_unit_category CHECK (unit_category IN ('', 'BEDSITTER', 'STUDIO', '1BR', '2BR', '3BR', '4BR', '5BR', 'OWN_COMPOUND', 'SHOP', 'OTHER', 'bedsitter', '1br', '2br', '3br_plus', 'commercial_shop'));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_alert_tags' AND conrelid = to_regclass('public.house_requests') AND pg_get_constraintdef(oid) NOT LIKE '%5BR%') THEN
    ALTER TABLE house_requests DROP CONSTRAINT chk_house_requests_alert_tags;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_alert_tags' AND conrelid = to_regclass('public.house_requests')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT chk_house_requests_alert_tags CHECK (alert_unit_tags <@ ARRAY['BEDSITTER','1BR','2BR','3BR','4BR','5BR','OWN_COMPOUND','SHOP']::text[]);
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_alert_channels' AND conrelid = to_regclass('public.house_requests') AND pg_get_constraintdef(oid) NOT LIKE '%cardinality%') THEN
    ALTER TABLE house_requests DROP CONSTRAINT chk_house_requests_alert_channels;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_requests_alert_channels' AND conrelid = to_regclass('public.house_requests')) THEN
    ALTER TABLE house_requests ADD CONSTRAINT chk_house_requests_alert_channels CHECK (alert_channels <@ ARRAY['web_push','whatsapp','sms']::text[] AND (NOT alert_opt_in OR (cardinality(alert_channels) > 0 AND cardinality(alert_unit_tags) > 0)));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_alert_clients_status' AND conrelid = to_regclass('public.house_alert_clients') AND pg_get_constraintdef(oid) NOT LIKE '%unsubscribed%') THEN
    ALTER TABLE house_alert_clients DROP CONSTRAINT chk_house_alert_clients_status;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_alert_clients_status' AND conrelid = to_regclass('public.house_alert_clients')) THEN
    ALTER TABLE house_alert_clients ADD CONSTRAINT chk_house_alert_clients_status CHECK (status IN ('active', 'paused', 'unsubscribed'));
  END IF;
  IF EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_alert_deliveries_status' AND conrelid = to_regclass('public.house_alert_deliveries') AND pg_get_constraintdef(oid) NOT LIKE '%cancelled%') THEN
    ALTER TABLE house_alert_deliveries DROP CONSTRAINT chk_house_alert_deliveries_status;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_house_alert_deliveries_status' AND conrelid = to_regclass('public.house_alert_deliveries')) THEN
    ALTER TABLE house_alert_deliveries ADD CONSTRAINT chk_house_alert_deliveries_status CHECK (status IN ('pending', 'sent', 'failed', 'cancelled'));
  END IF;
END $$;

-- Preserve 0027 rows and leave legacy tables intact for an in-flight older deploy.
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'house_alert_push_subscriptions' AND c.relkind IN ('r', 'p')) AND
     (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_push_subscriptions') AND attname IN ('endpoint_hash', 'client_key', 'endpoint', 'p256dh', 'auth', 'disabled_at', 'created_at', 'updated_at') AND attnum > 0 AND NOT attisdropped) = 8 THEN
    INSERT INTO house_alert_subscriptions (endpoint_hash, client_key, endpoint, p256dh, auth, disabled_at, created_at, updated_at)
    SELECT l.endpoint_hash, l.client_key, l.endpoint, l.p256dh, l.auth, l.disabled_at, l.created_at, l.updated_at FROM house_alert_push_subscriptions l
    WHERE EXISTS (SELECT 1 FROM house_alert_clients c WHERE c.client_key = l.client_key) ON CONFLICT (endpoint_hash) DO NOTHING;
  END IF;
  IF EXISTS (SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace WHERE n.nspname = 'public' AND c.relname = 'house_alert_listing_events' AND c.relkind IN ('r', 'p')) AND
     (SELECT count(*) FROM pg_attribute WHERE attrelid = to_regclass('public.house_alert_listing_events') AND attname IN ('id', 'listing_id', 'event_at', 'processed_at', 'next_attempt_at', 'attempts', 'last_error') AND attnum > 0 AND NOT attisdropped) = 7 THEN
    INSERT INTO house_alert_outbox (id, listing_id, event_at, processed_at, next_attempt_at, attempts, last_error)
    SELECT l.id, l.listing_id, l.event_at, l.processed_at, l.next_attempt_at, l.attempts, l.last_error FROM house_alert_listing_events l
    WHERE EXISTS (SELECT 1 FROM property_listings p WHERE p.id = l.listing_id) ON CONFLICT (id) DO NOTHING;
  END IF;
  IF to_regclass('public.house_alert_push_subscriptions') IS NULL THEN
    CREATE VIEW house_alert_push_subscriptions AS SELECT endpoint_hash, client_key, endpoint, p256dh, auth, disabled_at, created_at, updated_at FROM house_alert_subscriptions;
  END IF;
  IF to_regclass('public.house_alert_listing_events') IS NULL THEN
    CREATE VIEW house_alert_listing_events AS SELECT id, listing_id, event_at, processed_at, next_attempt_at, attempts, last_error FROM house_alert_outbox;
  END IF;
END $$;

CREATE OR REPLACE FUNCTION house_alert_capture_listing() RETURNS trigger AS $$
BEGIN
  IF NEW.moderation_status = 'live' AND NEW.availability_status = 'available'
     AND COALESCE(NULLIF(NEW.visibility_scope, ''), 'PUBLIC') = 'PUBLIC' AND NEW.audit_status <> 'blocked'
     AND (TG_OP = 'INSERT' OR OLD.moderation_status <> 'live' OR OLD.availability_status <> 'available'
          OR COALESCE(NULLIF(OLD.visibility_scope, ''), 'PUBLIC') <> 'PUBLIC' OR OLD.audit_status = 'blocked') THEN
    INSERT INTO house_alert_outbox (id, listing_id, event_at)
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
    INSERT INTO house_alert_outbox (id, listing_id, event_at)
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
