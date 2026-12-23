-- ---------------------------------------------------------------------------
-- 0015 — Dual water billing modes: Direct Amount/Arrears (default) vs
--        optional Meter Reading entry.
--
-- `water_billing_mode` is the ENTRY mode a plot defaults to when a monthly
-- water charge is captured:
--   'direct'  — the office/caretaker types the arrears B/F and the monthly
--               charge (e.g. KES 2,015) directly. No readings needed.
--   'metered' — the Previous/Current submeter calculator (`units × rate`).
-- It is orthogonal to `water_mode` (`shared_master_meter` |
-- `individual_submeter`), which still decides WHERE the figure comes from on
-- shared-meter plots. A unit may override the entry mode
-- (`tenants.water_billing_mode_override`, '' = follow the plot), and every
-- bill stamps the mode that produced it (`tenants.water_current_mode`:
-- 'direct' | 'metered' | 'shared' | '' when nothing is billed yet).
--
-- Additive and idempotent: replaying this file (Render boot, `check:ddl`)
-- is safe. Existing plots keep their history: a plot already running on
-- individual submeters with readings stays 'metered'; every other plot
-- defaults to the new primary 'direct' mode.
-- ---------------------------------------------------------------------------

ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "water_billing_mode" TEXT NOT NULL DEFAULT 'direct';
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "water_billing_mode_override" TEXT NOT NULL DEFAULT '';
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "water_current_mode" TEXT NOT NULL DEFAULT '';

-- Backfill only rows that cannot carry a value yet (the column was just
-- added, so the DEFAULT already wrote 'direct'). Plots whose units are read
-- from individual submeters keep the meter-reading entry mode; the office
-- can flip any plot to Direct Amount from Plot Settings / Utilities.
UPDATE "plots" SET "water_billing_mode" = 'metered'
  WHERE "water_mode" = 'individual_submeter'
    AND "water_billing_mode" = 'direct'
    AND EXISTS (
      SELECT 1 FROM "utility_unit_bills" b
      WHERE b.plot_id = "plots".id AND b.kind = 'water'
        AND b.curr_reading IS NOT NULL
    );

-- Stamp the mode behind each tenant's open bill from its unit-bill row, so
-- the ledger can show Direct Amount vs Metered for the amount already owed.
UPDATE "tenants" t SET "water_current_mode" = CASE
    WHEN b.mode = 'shared_master_meter' THEN 'shared'
    WHEN b.curr_reading IS NOT NULL THEN 'metered'
    ELSE 'direct'
  END
  FROM "utility_unit_bills" b
  WHERE b.tenant_id = t.id AND b.kind = 'water'
    AND b.billing_period = t.water_billing_month
    AND t.water_current_mode = '';

CREATE INDEX IF NOT EXISTS "idx_plots_water_billing_mode" ON "plots"("water_billing_mode");
CREATE INDEX IF NOT EXISTS "idx_tenants_water_current_mode" ON "tenants"("water_current_mode");
