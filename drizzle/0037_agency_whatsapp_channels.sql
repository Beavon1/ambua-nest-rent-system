-- 0037 — Per-agency WhatsApp channel mappings, tenant-bound OTP step-up and
-- the BSUID fallback for tenant matching.
--
-- Additive and replayable. Runtime mirror: the `agency whatsapp channels` and
-- `whatsapp otp challenges` blocks in `src/db/bootstrap.ts`, which is what
-- actually applies this on Render. No existing column, index or constraint is
-- altered; no row is rewritten except the harmless default backfill below.
--
-- What changes
--   * `agency_whatsapp_channels` — one row per Meta WhatsApp Business channel a
--     workspace has attached. `phone_number_id` is the inbound routing key and
--     is globally UNIQUE, so an event can only ever resolve to ONE agency.
--       - `waba_id`               the WhatsApp Business Account id (Meta entry.id)
--       - `display_phone`         the number as shown in WhatsApp Manager
--       - `encrypted_access_token` AES-256-GCM ciphertext, keyed ONLY by
--                                 WHATSAPP_TOKEN_ENC_KEY (see below)
--       - `key_version`           which key/version encrypted the token, so a
--                                 rotation can re-wrap rows without guessing
--       - `is_active`             a switched-off channel stops routing, loudly
--       - `is_sandbox_only`       sandbox channels never deliver live customer
--                                 messages, invoices, balances or receipts
--   * `whatsapp_otp_challenges` — the step-up gate for inbound WhatsApp. It is
--     bound to `(agency_id, phone_e164, tenant_id)` and stores only an HMAC of
--     the 4-digit code, keyed by `WHATSAPP_OTP_HMAC_KEY`. A 4-digit code has a
--     10,000-value space, so an unkeyed digest would be reversible from a
--     database dump in milliseconds. `attempts` / `max_attempts` and
--     `expires_at` provide the lockout; `locked_at` records the moment the
--     challenge burned.
--   * `tenants.whatsapp_bsuid` — the Business-Scoped User ID Meta can send
--     instead of (or alongside) a phone number. Tenant matching inside one
--     agency is normalized-E.164 first, BSUID as the fallback.
--
-- WHY THE KEY SEPARATION MATTERS
--   Token encryption (`WHATSAPP_TOKEN_ENC_KEY`), webhook signature checking
--   (`META_APP_SECRET` / `WHATSAPP_APP_SECRET`) and OTP hashing
--   (`WHATSAPP_OTP_HMAC_KEY`, and the website's `ASSISTANT_OTP_SECRET`) are
--   three different secrets for three different jobs. Reusing one for another
--   means a leak of the webhook secret also decrypts every stored Meta token,
--   or a signature oracle becomes an OTP oracle. The runtime refuses to use a
--   key that matches any of the others: it fails closed instead.
--
-- GUARDRAILS
--   * No agency is ever routed by a fallback. An inbound event whose
--     `phone_number_id` / `waba_id` matches no ACTIVE row is acknowledged and
--     dropped, so it cannot be answered with — or billed to — another
--     workspace's brand, till or paybill.
--   * Deleting `whatsapp_otp_challenges` rows older than 30 days is safe: codes
--     live 10 minutes and nothing references an old challenge.
--   * No ledger, commission, receipt, Till 9597373 or platform-billing
--     behaviour is touched. Those rows stay exactly as they are for the
--     platform owner's own workspace.

CREATE TABLE IF NOT EXISTS agency_whatsapp_channels (
  id text PRIMARY KEY NOT NULL,
  agency_id text NOT NULL,
  waba_id text NOT NULL DEFAULT '',
  phone_number_id text NOT NULL,
  display_phone text NOT NULL DEFAULT '',
  encrypted_access_token text NOT NULL DEFAULT '',
  key_version integer NOT NULL DEFAULT 1,
  is_active boolean NOT NULL DEFAULT true,
  is_sandbox_only boolean NOT NULL DEFAULT false,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

-- Exactly one workspace may own a given Meta phone number id.
CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_wa_channels_phone_number_id
  ON agency_whatsapp_channels (phone_number_id);
CREATE INDEX IF NOT EXISTS idx_agency_wa_channels_agency
  ON agency_whatsapp_channels (agency_id);
CREATE INDEX IF NOT EXISTS idx_agency_wa_channels_waba
  ON agency_whatsapp_channels (waba_id) WHERE waba_id <> '';

CREATE TABLE IF NOT EXISTS whatsapp_otp_challenges (
  id text PRIMARY KEY NOT NULL,
  agency_id text NOT NULL,
  phone_e164 text NOT NULL,
  tenant_id text NOT NULL DEFAULT '',
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  status text NOT NULL DEFAULT 'pending',
  locked_at timestamp with time zone,
  expires_at timestamp with time zone NOT NULL,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_whatsapp_otp_binding
  ON whatsapp_otp_challenges (agency_id, phone_e164, tenant_id);
CREATE INDEX IF NOT EXISTS idx_whatsapp_otp_status
  ON whatsapp_otp_challenges (status, expires_at);

-- BSUID fallback for tenant matching (empty = not provided by Meta).
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS whatsapp_bsuid TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS idx_tenants_whatsapp_bsuid
  ON tenants (whatsapp_bsuid) WHERE whatsapp_bsuid <> '';
