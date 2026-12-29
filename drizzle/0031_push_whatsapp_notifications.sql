-- 0031 — Multi-channel push (FCM) + WhatsApp promotional subscriber storage.
--
-- Two new tables back the notification layer:
--   * push_subscriptions    — one row per FCM device token (web PWA + Android
--                             APK/WebView). Tokens are unique; re-registering
--                             a token rebinds it to the latest user.
--   * whatsapp_subscribers  — opted-in WhatsApp broadcast recipients. STOP /
--                             UNSUBSCRIBE replies flip promo_opt_in to FALSE
--                             and stamp opted_out_at.
--
-- Single rooms are deliberately absent from every vocabulary here: the
-- application layer rejects single-room preferences in validation, and no
-- CHECK constraint below admits them.
--
-- Additive and idempotent: safe to replay on every cold start. Mirrored by
-- src/db/bootstrap.ts (bootstrap version 2026-12-29.1).

CREATE TABLE IF NOT EXISTS "push_subscriptions" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL DEFAULT '',
  "role" text NOT NULL DEFAULT 'tenant',
  "fcm_token" text NOT NULL,
  "platform" text NOT NULL DEFAULT 'web',
  "preferred_areas" text[] NOT NULL DEFAULT '{}'::text[],
  "promo_opt_in" boolean NOT NULL DEFAULT FALSE,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "whatsapp_subscribers" (
  "id" text PRIMARY KEY,
  "phone" text NOT NULL,
  "name" text NOT NULL DEFAULT '',
  "role" text NOT NULL DEFAULT 'tenant',
  "preferred_areas" text[] NOT NULL DEFAULT '{}'::text[],
  "unit_types" text[] NOT NULL DEFAULT '{}'::text[],
  "promo_opt_in" boolean NOT NULL DEFAULT FALSE,
  "opted_out_at" timestamp with time zone,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW()
);

-- One FCM token belongs to exactly one subscription row.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_push_subscriptions_fcm_token"
  ON "push_subscriptions" ("fcm_token");

-- Broadcast targeting: role + opt-in, then area/unit matching in the app.
CREATE INDEX IF NOT EXISTS "idx_push_subscriptions_role_opt_in"
  ON "push_subscriptions" ("role", "promo_opt_in");

CREATE INDEX IF NOT EXISTS "idx_push_subscriptions_user"
  ON "push_subscriptions" ("user_id");

-- One WhatsApp subscriber per canonical phone number.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_whatsapp_subscribers_phone"
  ON "whatsapp_subscribers" ("phone");

CREATE INDEX IF NOT EXISTS "idx_whatsapp_subscribers_role_opt_in"
  ON "whatsapp_subscribers" ("role", "promo_opt_in");

CREATE INDEX IF NOT EXISTS "idx_whatsapp_subscribers_opted_out"
  ON "whatsapp_subscribers" ("opted_out_at");

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_push_subscriptions_role' AND conrelid = to_regclass('public.push_subscriptions')) THEN
    ALTER TABLE "push_subscriptions" ADD CONSTRAINT "chk_push_subscriptions_role"
      CHECK ("role" IN ('admin', 'scout', 'tenant'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_push_subscriptions_platform' AND conrelid = to_regclass('public.push_subscriptions')) THEN
    ALTER TABLE "push_subscriptions" ADD CONSTRAINT "chk_push_subscriptions_platform"
      CHECK ("platform" IN ('web', 'android'));
  END IF;
END $$;

DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_whatsapp_subscribers_role' AND conrelid = to_regclass('public.whatsapp_subscribers')) THEN
    ALTER TABLE "whatsapp_subscribers" ADD CONSTRAINT "chk_whatsapp_subscribers_role"
      CHECK ("role" IN ('admin', 'scout', 'tenant'));
  END IF;
END $$;
