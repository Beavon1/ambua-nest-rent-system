-- 0035 — Assistant OTP challenges (public chat financial access).
--
-- Additive and replayable. Runtime mirror: the `assistant otp challenges` block
-- in `src/db/bootstrap.ts` (startup bootstrap transaction), which is what
-- actually creates the table on Render.
--
-- What changes
--   * New table `assistant_otp_challenges` only. No existing table, column,
--     index or constraint is altered.
--
-- Why
--   The public "Chat with Ambua Nest" widget can answer questions about a
--   tenant's balance, a landlord's payout or an agency's portfolio — but only
--   for the account that owns the requesting phone number. A phone number typed
--   into a web form is an assertion, not a credential, so the assistant texts a
--   4-digit code to that number over the agency's own WhatsApp and releases
--   nothing financial until it comes back.
--
--   * `code_hash` is an HMAC-SHA256 keyed by `ASSISTANT_OTP_SECRET`, not a bare
--     digest. A 4-digit code has a 10,000-value space, which is reversible from
--     a database dump in milliseconds without a key. When the secret is absent
--     the feature fails closed: no codes are issued and the public channel gets
--     no financial tools.
--   * `attempts` / `max_attempts` cap guessing, `expires_at` bounds the code to
--     10 minutes, and a successful verify mints a random 32-byte session token
--     stored as `session_token_hash` (the browser holds it in an httpOnly
--     cookie, never in localStorage).
--   * `role`, `tenant_id` and `landlord_name` are snapshotted at issue time, so
--     a verified session can never be escalated to a wider scope afterwards.
--
-- Guardrails
--   * Deleting rows older than 30 days is safe: no challenge or session outlives
--     that window (codes live 10 minutes, sessions 30 days).
--   * No ledger, commission, receipt or Till 9597373 behaviour is touched.

CREATE TABLE IF NOT EXISTS assistant_otp_challenges (
  id text PRIMARY KEY NOT NULL,
  agency_id text NOT NULL,
  phone text NOT NULL,
  code_hash text NOT NULL,
  attempts integer NOT NULL DEFAULT 0,
  max_attempts integer NOT NULL DEFAULT 5,
  status text NOT NULL DEFAULT 'pending',
  role text NOT NULL DEFAULT 'guest',
  tenant_id text NOT NULL DEFAULT '',
  landlord_name text NOT NULL DEFAULT '',
  actor_name text NOT NULL DEFAULT '',
  session_token_hash text NOT NULL DEFAULT '',
  expires_at timestamp with time zone NOT NULL,
  session_expires_at timestamp with time zone,
  created_at timestamp with time zone NOT NULL DEFAULT now(),
  updated_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_assistant_otp_phone ON assistant_otp_challenges (phone);
CREATE INDEX IF NOT EXISTS idx_assistant_otp_session ON assistant_otp_challenges (session_token_hash);
CREATE INDEX IF NOT EXISTS idx_assistant_otp_status ON assistant_otp_challenges (status);
