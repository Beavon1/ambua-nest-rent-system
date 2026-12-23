-- v2: landlord payout days and itemised expenses, payer aliases, water flat
-- fees, move-out deposit settlements, payment plans and the rent ladder.
-- Additive only (also applied idempotently by src/db/bootstrap.ts at boot).
ALTER TABLE plots ADD COLUMN IF NOT EXISTS payout_day INTEGER NOT NULL DEFAULT 15;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS remit_utilities BOOLEAN NOT NULL DEFAULT TRUE;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS water_rate_per_unit NUMERIC(12,4) NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS service_fee_amount NUMERIC(12,2) NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE plots ADD COLUMN IF NOT EXISTS service_fee_label TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_active BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_note TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_set_by TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS payment_plan_set_at TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS flat_fee NUMERIC(12,2) NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE utility_unit_bills ADD COLUMN IF NOT EXISTS flat_fee_label TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS manual_expenses_amount DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS water_collected DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS other_utilities_collected DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS utilities_remitted BOOLEAN NOT NULL DEFAULT TRUE;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS deposits_held_snapshot DOUBLE PRECISION NOT NULL DEFAULT 0;
--> statement-breakpoint
ALTER TABLE landlord_payout_batches ADD COLUMN IF NOT EXISTS payout_due_date TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
UPDATE landlord_payout_batches
  SET manual_expenses_amount = expenses_amount,
      other_utilities_collected = GREATEST(gross_collected - rent_collected, 0)
  WHERE payout_due_date = '' AND manual_expenses_amount = 0 AND other_utilities_collected = 0;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS ladder_enabled BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS rent_due_day INTEGER NOT NULL DEFAULT 5;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS pre_due_enabled BOOLEAN NOT NULL DEFAULT TRUE;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS pre_due_days INTEGER NOT NULL DEFAULT 3;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS overdue_enabled BOOLEAN NOT NULL DEFAULT TRUE;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS overdue_days INTEGER NOT NULL DEFAULT 3;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS auto_lockout_enabled BOOLEAN NOT NULL DEFAULT FALSE;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS lockout_days INTEGER NOT NULL DEFAULT 10;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS lockout_penalty DOUBLE PRECISION NOT NULL DEFAULT 1000;
--> statement-breakpoint
ALTER TABLE reminder_schedules ADD COLUMN IF NOT EXISTS ladder_last_run_date TEXT NOT NULL DEFAULT '';
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS plot_expenses (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL DEFAULT '',
  unit_number TEXT NOT NULL DEFAULT '',
  billing_period TEXT NOT NULL,
  expense_date TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'repair',
  description TEXT NOT NULL DEFAULT '',
  amount NUMERIC(12,2) NOT NULL,
  receipt_image TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  submitted_by_name TEXT NOT NULL DEFAULT '',
  submitted_by_role TEXT NOT NULL DEFAULT '',
  reviewed_by_name TEXT NOT NULL DEFAULT '',
  reviewed_at TEXT NOT NULL DEFAULT '',
  review_note TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_plot_expenses_plot_period ON plot_expenses(agency_id, plot_id, billing_period);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_plot_expenses_status ON plot_expenses(agency_id, status);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS payer_aliases (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  payer_phone_or_name TEXT NOT NULL,
  alias_type TEXT NOT NULL DEFAULT 'phone',
  payer_label TEXT NOT NULL DEFAULT '',
  unit_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  verified BOOLEAN NOT NULL DEFAULT TRUE,
  verified_by_name TEXT NOT NULL DEFAULT '',
  source_event_id TEXT NOT NULL DEFAULT '',
  use_count INTEGER NOT NULL DEFAULT 0,
  last_used_at TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_payer_alias_unit ON payer_aliases(agency_id, payer_phone_or_name, unit_id);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_payer_alias_unit ON payer_aliases(unit_id);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS move_out_settlements (
  id TEXT PRIMARY KEY,
  reference TEXT NOT NULL,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  plot_id TEXT NOT NULL REFERENCES plots(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  tenant_name TEXT NOT NULL DEFAULT '',
  unit_number TEXT NOT NULL DEFAULT '',
  move_out_date TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open',
  deposit_held NUMERIC(12,2) NOT NULL DEFAULT 0,
  rent_arrears NUMERIC(12,2) NOT NULL DEFAULT 0,
  unpaid_water NUMERIC(12,2) NOT NULL DEFAULT 0,
  unpaid_power NUMERIC(12,2) NOT NULL DEFAULT 0,
  cleaning_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
  damage_charge NUMERIC(12,2) NOT NULL DEFAULT 0,
  charge_notes TEXT NOT NULL DEFAULT '',
  net_refund NUMERIC(12,2) NOT NULL DEFAULT 0,
  refund_mpesa_code TEXT NOT NULL DEFAULT '',
  refund_date TEXT NOT NULL DEFAULT '',
  tenant_signature_name TEXT NOT NULL DEFAULT '',
  tenant_signature_data TEXT NOT NULL DEFAULT '',
  tenant_signed_at TEXT NOT NULL DEFAULT '',
  staff_signature_name TEXT NOT NULL DEFAULT '',
  staff_signature_data TEXT NOT NULL DEFAULT '',
  staff_signed_at TEXT NOT NULL DEFAULT '',
  started_by_name TEXT NOT NULL DEFAULT '',
  completed_by_name TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT '',
  vacant_unit_id TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_move_out_live_tenant ON move_out_settlements(tenant_id) WHERE status <> 'cancelled';
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_move_out_agency_status ON move_out_settlements(agency_id, status);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS rent_ladder_events (
  id TEXT PRIMARY KEY,
  agency_id TEXT NOT NULL REFERENCES agencies(id) ON DELETE CASCADE,
  tenant_id TEXT NOT NULL REFERENCES tenants(id) ON DELETE CASCADE,
  billing_period TEXT NOT NULL,
  step TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'sending',
  detail TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
--> statement-breakpoint
CREATE UNIQUE INDEX IF NOT EXISTS uq_rent_ladder_step ON rent_ladder_events(agency_id, tenant_id, billing_period, step);
--> statement-breakpoint
ALTER TABLE tenants ADD COLUMN IF NOT EXISTS water_paid_applied DOUBLE PRECISION;
--> statement-breakpoint
UPDATE tenants SET water_paid_applied = COALESCE((
  SELECT SUM(p.water_amount) FROM payments p
  WHERE p.tenant_id = tenants.id AND p.approval_stage <> 'voided'
), 0) WHERE water_paid_applied IS NULL;
--> statement-breakpoint
ALTER TABLE tenants ALTER COLUMN water_paid_applied SET DEFAULT 0;
--> statement-breakpoint
ALTER TABLE tenants ALTER COLUMN water_paid_applied SET NOT NULL;
