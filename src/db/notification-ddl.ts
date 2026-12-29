/**
 * Notification-layer DDL (migration 0031).
 *
 * Mirrors drizzle/0031_push_whatsapp_notifications.sql exactly. Executed by
 * the startup bootstrap transaction and by the targeted lazy repair
 * (`ensureNotificationSchema`) so a cold start can never miss these tables.
 *
 * Additive + idempotent only — every CREATE is IF NOT EXISTS and every added
 * constraint sits inside a pg_constraint guard that filters on BOTH conname
 * and conrelid (see scripts/check-ddl-idempotency.mjs).
 */
export const NOTIFICATION_DDL: readonly string[] = [
  `CREATE TABLE IF NOT EXISTS "push_subscriptions" (
  "id" text PRIMARY KEY,
  "user_id" text NOT NULL DEFAULT '',
  "role" text NOT NULL DEFAULT 'tenant',
  "fcm_token" text NOT NULL,
  "platform" text NOT NULL DEFAULT 'web',
  "preferred_areas" text[] NOT NULL DEFAULT '{}'::text[],
  "promo_opt_in" boolean NOT NULL DEFAULT FALSE,
  "created_at" timestamp with time zone NOT NULL DEFAULT NOW(),
  "updated_at" timestamp with time zone NOT NULL DEFAULT NOW()
)`,

  `CREATE TABLE IF NOT EXISTS "whatsapp_subscribers" (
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
)`,

  `CREATE UNIQUE INDEX IF NOT EXISTS "uq_push_subscriptions_fcm_token"
  ON "push_subscriptions" ("fcm_token")`,

  `CREATE INDEX IF NOT EXISTS "idx_push_subscriptions_role_opt_in"
  ON "push_subscriptions" ("role", "promo_opt_in")`,

  `CREATE INDEX IF NOT EXISTS "idx_push_subscriptions_user"
  ON "push_subscriptions" ("user_id")`,

  `CREATE UNIQUE INDEX IF NOT EXISTS "uq_whatsapp_subscribers_phone"
  ON "whatsapp_subscribers" ("phone")`,

  `CREATE INDEX IF NOT EXISTS "idx_whatsapp_subscribers_role_opt_in"
  ON "whatsapp_subscribers" ("role", "promo_opt_in")`,

  `CREATE INDEX IF NOT EXISTS "idx_whatsapp_subscribers_opted_out"
  ON "whatsapp_subscribers" ("opted_out_at")`,

  `DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_push_subscriptions_role' AND conrelid = to_regclass('public.push_subscriptions')) THEN
    ALTER TABLE "push_subscriptions" ADD CONSTRAINT "chk_push_subscriptions_role"
      CHECK ("role" IN ('admin', 'scout', 'tenant'));
  END IF;
END $$;`,

  `DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_push_subscriptions_platform' AND conrelid = to_regclass('public.push_subscriptions')) THEN
    ALTER TABLE "push_subscriptions" ADD CONSTRAINT "chk_push_subscriptions_platform"
      CHECK ("platform" IN ('web', 'android'));
  END IF;
END $$;`,

  `DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname = 'chk_whatsapp_subscribers_role' AND conrelid = to_regclass('public.whatsapp_subscribers')) THEN
    ALTER TABLE "whatsapp_subscribers" ADD CONSTRAINT "chk_whatsapp_subscribers_role"
      CHECK ("role" IN ('admin', 'scout', 'tenant'));
  END IF;
END $$;`,
];

/**
 * Same probe shape as VIEWING_BOOKING_SCHEMA_PROBE: returns the list of
 * expected objects that are missing, so the lazy repair can decide whether
 * to replay the DDL.
 */
export const NOTIFICATION_SCHEMA_PROBE = `
  SELECT ARRAY(
    SELECT expected.name FROM (VALUES
      ('table:push_subscriptions'),
      ('table:whatsapp_subscribers'),
      ('index:uq_push_subscriptions_fcm_token'),
      ('index:idx_push_subscriptions_role_opt_in'),
      ('index:idx_push_subscriptions_user'),
      ('index:uq_whatsapp_subscribers_phone'),
      ('index:idx_whatsapp_subscribers_role_opt_in'),
      ('index:idx_whatsapp_subscribers_opted_out'),
      ('column:push_subscriptions.fcm_token'),
      ('column:push_subscriptions.preferred_areas'),
      ('column:push_subscriptions.promo_opt_in'),
      ('column:whatsapp_subscribers.phone'),
      ('column:whatsapp_subscribers.unit_types'),
      ('column:whatsapp_subscribers.opted_out_at')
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
