-- ---------------------------------------------------------------------------
-- 0019 — Commission ledger direction & receipt matching (Ambua Nest Realty).
-- Renumbered from 0018: 0018 is taken by 0018_platform_billing_security.sql.
--
-- Additive & replayable: every ALTER / CREATE uses IF NOT EXISTS, and the same
-- DDL is mirrored by the boot-time bootstrap (`src/db/bootstrap.ts`) and
-- `src/db/schema.ts`.
--
--   * `commission_proofs` becomes the COMMISSION_RECEIVED ledger. Each pasted
--     landlord payment is a receipt with a match status, a review flag, the
--     landlord/property hints it carried and a replay hash. Existing rows
--     default to matched COMMISSION_RECEIVED entries, so history is unchanged.
--   * A month is settled only when matched receipts cover its COMMISSION_DUE.
-- ---------------------------------------------------------------------------

ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "entry_type" TEXT NOT NULL DEFAULT 'COMMISSION_RECEIVED';
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "match_status" TEXT NOT NULL DEFAULT 'matched';
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "needs_review" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "review_reason" TEXT NOT NULL DEFAULT '';
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "due_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "landlord_hint" TEXT NOT NULL DEFAULT '';
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "property_hint" TEXT NOT NULL DEFAULT '';
ALTER TABLE "commission_proofs" ADD COLUMN IF NOT EXISTS "message_hash" TEXT NOT NULL DEFAULT '';
CREATE INDEX IF NOT EXISTS "idx_commission_proofs_plot_period" ON "commission_proofs" ("agency_id", "plot_id", "billing_period");
CREATE INDEX IF NOT EXISTS "idx_commission_proofs_hash" ON "commission_proofs" ("agency_id", "message_hash");
