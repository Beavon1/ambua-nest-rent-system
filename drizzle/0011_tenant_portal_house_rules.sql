-- Tenant-portal lease summary: plot house rules + plot-wide announcements.
-- Additive only (also applied idempotently by src/db/bootstrap.ts at boot).
ALTER TABLE plots ADD COLUMN IF NOT EXISTS house_rules TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS announcements TEXT NOT NULL DEFAULT '';
