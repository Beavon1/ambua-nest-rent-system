-- Gemini financial-assistant public identity verification.
-- Codes are SHA-256 hashed, short-lived and bound to an httpOnly browser cookie.
CREATE TABLE IF NOT EXISTS "assistant_otp_challenges" (
  "id" text PRIMARY KEY NOT NULL,
  "phone" text NOT NULL,
  "code_hash" text NOT NULL,
  "attempts" integer DEFAULT 0 NOT NULL,
  "expires_at" timestamp with time zone NOT NULL,
  "verified_at" timestamp with time zone,
  "consumed_at" timestamp with time zone,
  "created_at" timestamp with time zone DEFAULT now() NOT NULL
);
CREATE INDEX IF NOT EXISTS "idx_assistant_otp_phone"
  ON "assistant_otp_challenges" ("phone", "created_at");
CREATE INDEX IF NOT EXISTS "idx_assistant_otp_expires"
  ON "assistant_otp_challenges" ("expires_at");
