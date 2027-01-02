-- 0038 — WebAuthn Passkeys ("Fingerprint / Face Scan") credentials.
--
-- Additive and replayable. Runtime mirror: the `webauthn credentials` block in
-- `src/db/bootstrap.ts`, which is what actually applies this on Render.
--
-- One row per platform authenticator registered by an actor. Only the
-- base64url credential id and COSE public key are stored — private keys never
-- leave the device. `actor_id` is a prefixed, stable key
-- (`staff:<agency_users.id>`, `agency:<agencies.id>`, `scout:<marketplaceAgents.id>`),
-- and `session_scope` records the session role (`admin` | `scout_only`) the
-- credential is allowed to mint. Every passkey login re-checks the live
-- account and workspace suspension status before issuing ambua_session and
-- ambua_refresh. Password, access-code and WhatsApp OTP sign-in are untouched.

CREATE TABLE IF NOT EXISTS webauthn_credentials (
  id text PRIMARY KEY NOT NULL,
  actor_id text NOT NULL,
  agency_id text NOT NULL,
  credential_id text NOT NULL,
  public_key text NOT NULL,
  counter integer NOT NULL DEFAULT 0,
  transports text[] NOT NULL DEFAULT '{}'::text[],
  device_name text NOT NULL DEFAULT 'This device',
  session_scope text NOT NULL DEFAULT 'admin',
  created_at timestamp with time zone NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_webauthn_credentials_credential_id
  ON webauthn_credentials (credential_id);
CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_actor
  ON webauthn_credentials (actor_id, agency_id);
CREATE INDEX IF NOT EXISTS idx_webauthn_credentials_scope
  ON webauthn_credentials (session_scope);
