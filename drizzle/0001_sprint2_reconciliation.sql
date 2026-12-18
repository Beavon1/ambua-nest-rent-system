-- ---------------------------------------------------------------------------
-- Sprint 2: M-Pesa reconciliation, WhatsApp delivery log, audit scope columns.
--
-- Idempotent and non-destructive: safe to run on a live database that already
-- has data. No table is dropped, no column is renamed, nothing is deleted.
--
-- NOTE: the application also reconciles this schema on boot through
--       src/db/bootstrap.ts (the same statements, plus backfills). Running this
--       file manually is optional and equivalent.
-- ---------------------------------------------------------------------------

-- 1. M-Pesa ingestion ledger ------------------------------------------------
CREATE TABLE IF NOT EXISTS mpesa_ingestion_events (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  source TEXT NOT NULL DEFAULT 'paste',
  mpesa_receipt_number TEXT NOT NULL DEFAULT '',
  fallback_hash TEXT NOT NULL DEFAULT '',
  raw_message TEXT NOT NULL DEFAULT '',
  amount DOUBLE PRECISION NOT NULL DEFAULT 0,
  sender_phone TEXT NOT NULL DEFAULT '',
  sender_name TEXT NOT NULL DEFAULT '',
  account_reference TEXT NOT NULL DEFAULT '',
  billing_period TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'needs_review',
  match_strategy TEXT NOT NULL DEFAULT 'none',
  match_confidence INTEGER NOT NULL DEFAULT 0,
  review_reasons TEXT NOT NULL DEFAULT '[]',
  tenant_id TEXT NOT NULL DEFAULT '',
  plot_id TEXT NOT NULL DEFAULT '',
  submission_id TEXT NOT NULL DEFAULT '',
  payment_id TEXT NOT NULL DEFAULT '',
  reviewed_by TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint

-- The double-credit guard: one receipt number per workspace, one content hash
-- per workspace. Blank values are excluded so manual entries stay allowed.
CREATE UNIQUE INDEX IF NOT EXISTS uq_mpesa_ing_agency_receipt
  ON mpesa_ingestion_events (agency_id, mpesa_receipt_number)
  WHERE mpesa_receipt_number <> '';
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_mpesa_ing_agency_hash
  ON mpesa_ingestion_events (agency_id, fallback_hash)
  WHERE fallback_hash <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mpesa_ing_agency_status
  ON mpesa_ingestion_events (agency_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mpesa_ing_tenant
  ON mpesa_ingestion_events (tenant_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mpesa_ing_created
  ON mpesa_ingestion_events (created_at);
--> statement-breakpoint

-- 2. WhatsApp delivery log --------------------------------------------------
CREATE TABLE IF NOT EXISTS whatsapp_messages (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL DEFAULT 'ambua-nest-agency',
  direction TEXT NOT NULL DEFAULT 'outbound',
  wa_message_id TEXT NOT NULL DEFAULT '',
  related_type TEXT NOT NULL DEFAULT '',
  related_id TEXT NOT NULL DEFAULT '',
  recipient_phone TEXT NOT NULL DEFAULT '',
  template_name TEXT NOT NULL DEFAULT '',
  body_preview TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'queued',
  error TEXT NOT NULL DEFAULT '',
  provider TEXT NOT NULL DEFAULT 'cloud',
  attempts INTEGER NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_wa_msg_agency_message
  ON whatsapp_messages (agency_id, wa_message_id)
  WHERE wa_message_id <> '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_wa_msg_agency_status
  ON whatsapp_messages (agency_id, status);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_wa_msg_related
  ON whatsapp_messages (related_type, related_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_wa_msg_created
  ON whatsapp_messages (created_at);
--> statement-breakpoint

-- 3. Audit trail: portal scope + before/after -------------------------------
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_portal TEXT NOT NULL DEFAULT 'admin';
--> statement-breakpoint
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS actor_scope TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS before_json TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS after_json TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS ip_hash TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE audit_logs ADD COLUMN IF NOT EXISTS user_agent TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_audit_logs_action ON audit_logs (action);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_audit_logs_created ON audit_logs (created_at);
--> statement-breakpoint

-- 4. Ledger rows remember which ingestion produced them ---------------------
ALTER TABLE payments ADD COLUMN IF NOT EXISTS ingestion_event_id TEXT NOT NULL DEFAULT '';
--> statement-breakpoint

-- 5. Ledger-level double-credit guard --------------------------------------
-- Only created when the existing rows allow it. Pre-existing duplicates (from
-- before reconciliation existed) are left untouched and reported, never
-- deleted.
DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_class WHERE relname = 'uq_payments_agency_mpesa_code'
  ) THEN
    IF EXISTS (
      SELECT 1
      FROM payments
      WHERE mpesa_code <> ''
      GROUP BY agency_id, mpesa_code
      HAVING COUNT(*) > 1
    ) THEN
      RAISE NOTICE 'Skipping uq_payments_agency_mpesa_code: pre-existing duplicate M-Pesa codes found. Application-level dedup stays active.';
    ELSE
      CREATE UNIQUE INDEX uq_payments_agency_mpesa_code
        ON payments (agency_id, mpesa_code)
        WHERE mpesa_code <> '';
    END IF;
  END IF;
END $$;
