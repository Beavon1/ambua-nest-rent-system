-- ---------------------------------------------------------------------------
-- 0023 — Eldoret house-hunter workflow: optional per-listing viewing fee (KES)
--
-- Real Eldoret listings charge a viewing fee, and tenants deserve to see that
-- before they call. Every public listing states "Viewing fee charges apply";
-- the exact amount is optional. NULL keeps the notice without a figure.
--
-- Additive and replayable: the amount is nullable, so existing rows and every
-- legacy landlord/lease/M-Pesa table are untouched. Mirrored by the boot-time
-- bootstrap in `src/db/bootstrap.ts` and by `src/db/schema.ts`.
-- ---------------------------------------------------------------------------

ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "viewing_fee_kes" INTEGER NULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'chk_property_listings_viewing_fee'
      AND conrelid = to_regclass('public.property_listings')
  ) THEN
    ALTER TABLE "property_listings"
      ADD CONSTRAINT "chk_property_listings_viewing_fee"
      CHECK ("viewing_fee_kes" IS NULL OR "viewing_fee_kes" >= 0);
  END IF;
END $$;
