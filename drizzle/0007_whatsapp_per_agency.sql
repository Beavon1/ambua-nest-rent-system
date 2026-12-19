-- ----------------------------------------------------------------------------
-- 0007 — Per-agency WhatsApp integration & automation
--
-- Additive only, every statement idempotent (`IF NOT EXISTS`), so it replays on
-- a fresh database, a partially-upgraded one, or production that already carries
-- 0000–0006. The runtime bootstrap issues the same DDL through
-- wrapClientInSavepoints() (see src/db/bootstrap.ts).
--
-- Isolation contract:
--   * credentials live per agency_id, AES-256-GCM encrypted, never rendered
--   * inbound events route by phone_number_id / waba_id / routing key only
--   * an external agency never inherits the platform (Ambua Nest) number
-- ----------------------------------------------------------------------------

-- 1. Connection (one row per agency) ------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_connections (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  provider TEXT NOT NULL DEFAULT 'meta_cloud',           -- meta_cloud | twilio | custom
  phone_number_id TEXT NOT NULL DEFAULT '',
  waba_id TEXT NOT NULL DEFAULT '',
  display_phone_number TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'not_configured',          -- not_configured | pending | connected | error | disabled
  webhook_routing_key TEXT NOT NULL DEFAULT '',
  access_token_enc TEXT NOT NULL DEFAULT '',
  app_secret_enc TEXT NOT NULL DEFAULT '',
  verify_token_enc TEXT NOT NULL DEFAULT '',
  api_version TEXT NOT NULL DEFAULT 'v21.0',
  last_event_at TIMESTAMPTZ,
  last_error TEXT NOT NULL DEFAULT '',
  verified_at TEXT NOT NULL DEFAULT '',
  created_by_user_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  updated_by_user_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_connections_agency ON whatsapp_connections(agency_id);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_connections_phone_number_id
  ON whatsapp_connections(phone_number_id) WHERE phone_number_id <> '';
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_connections_routing_key
  ON whatsapp_connections(webhook_routing_key) WHERE webhook_routing_key <> '';
CREATE INDEX IF NOT EXISTS idx_wa_connections_status ON whatsapp_connections(status);

-- 2. Auto-reply rules (one row per agency) ------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_automation (
  agency_id TEXT PRIMARY KEY,
  auto_reply_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  business_hours_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  business_days TEXT NOT NULL DEFAULT '1,2,3,4,5',
  business_start TEXT NOT NULL DEFAULT '08:00',
  business_end TEXT NOT NULL DEFAULT '17:00',
  timezone TEXT NOT NULL DEFAULT 'Africa/Nairobi',
  after_hours_text TEXT NOT NULL DEFAULT 'Thank you for your message. Our office is closed right now — we will reply when we open.',
  fallback_text TEXT NOT NULL DEFAULT 'Thank you for your message. A member of our team will get back to you shortly.',
  opt_out_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  opt_out_keywords TEXT NOT NULL DEFAULT 'STOP,UNSUBSCRIBE,STOP ALL',
  opt_out_reply_text TEXT NOT NULL DEFAULT 'You have been unsubscribed from automated WhatsApp messages. Reply START to resume.',
  updated_by_user_id TEXT NOT NULL DEFAULT '',
  updated_by_name TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 3. Opt-outs ----------------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_opt_outs (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  phone TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'opt_out',                   -- opt_out | opt_in
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'webhook',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_opt_out_agency_phone ON whatsapp_opt_outs(agency_id, phone);
CREATE INDEX IF NOT EXISTS idx_wa_opt_out_state ON whatsapp_opt_outs(agency_id, state);

-- 4. Outbound queue ----------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_outbound_queue (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'other',                      -- receipt | reminder | notice | chat | other
  recipient_phone TEXT NOT NULL DEFAULT '',
  body_preview TEXT NOT NULL DEFAULT '',
  template_name TEXT NOT NULL DEFAULT '',
  template_status TEXT NOT NULL DEFAULT 'not_applicable',   -- not_applicable | unknown | pending | approved | rejected | paused
  status TEXT NOT NULL DEFAULT 'queued',                   -- queued | sending | sent | failed | suppressed | cancelled
  credential_source TEXT NOT NULL DEFAULT 'none',          -- agency | platform | none
  attempts INTEGER NOT NULL DEFAULT 0,
  last_error TEXT NOT NULL DEFAULT '',
  wa_message_id TEXT NOT NULL DEFAULT '',
  related_type TEXT NOT NULL DEFAULT '',
  related_id TEXT NOT NULL DEFAULT '',
  created_by_name TEXT NOT NULL DEFAULT '',
  processed_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS idx_wa_queue_agency_status ON whatsapp_outbound_queue(agency_id, status);
CREATE INDEX IF NOT EXISTS idx_wa_queue_agency_kind ON whatsapp_outbound_queue(agency_id, kind);
CREATE INDEX IF NOT EXISTS idx_wa_queue_created ON whatsapp_outbound_queue(created_at);

-- 5. Template registry -------------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_templates (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL,
  name TEXT NOT NULL,
  language_code TEXT NOT NULL DEFAULT 'en',
  category TEXT NOT NULL DEFAULT 'UTILITY',
  status TEXT NOT NULL DEFAULT 'unknown',                  -- approved | pending | rejected | paused | unknown
  last_synced_at TIMESTAMPTZ,
  note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_templates_agency_name_lang
  ON whatsapp_templates(agency_id, name, language_code);
CREATE INDEX IF NOT EXISTS idx_wa_templates_agency_status ON whatsapp_templates(agency_id, status);
