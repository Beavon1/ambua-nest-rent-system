-- ---------------------------------------------------------------------------
-- 0008 — Multi-rail payments, M-Pesa STK Push, dual collection models,
--        power/water utility split, bulk intake and 3-stage receipt events.
--
-- Additive and idempotent: every statement is safe to replay, which is what
-- lets `npm run check:ddl` and the Render boot transaction both pass.
-- ---------------------------------------------------------------------------


-- agencies
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "payment_modes" TEXT NOT NULL DEFAULT 'mpesa_send_money,mpesa_paybill,cash';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "receiving_mode_default" TEXT NOT NULL DEFAULT 'paybill';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "till_number" TEXT NOT NULL DEFAULT '';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "bank_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "bank_code" TEXT NOT NULL DEFAULT '';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "bank_account_number" TEXT NOT NULL DEFAULT '';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "bank_account_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "collection_mode_default" TEXT NOT NULL DEFAULT 'agency_collected_remit';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "stk_enabled" BOOLEAN NOT NULL DEFAULT FALSE;
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "stk_shortcode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "agencies" ADD COLUMN IF NOT EXISTS "stk_shortcode_type" TEXT NOT NULL DEFAULT 'CustomerPayBillOnline';

-- plots
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "collection_mode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_mode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_paybill" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_till" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_bank_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_bank_code" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_bank_account" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "receiving_account_ref" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "landlord_paybill" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "landlord_till" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "landlord_bank_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "landlord_bank_code" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "landlord_bank_account" TEXT NOT NULL DEFAULT '';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "water_responsibility" TEXT NOT NULL DEFAULT 'tenant';
ALTER TABLE "plots" ADD COLUMN IF NOT EXISTS "power_responsibility" TEXT NOT NULL DEFAULT 'tenant';

-- tenants
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "power_arrears" NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "current_power_bill" NUMERIC(12,2) NOT NULL DEFAULT 0;
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "power_billing_month" TEXT NOT NULL DEFAULT '';
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "power_meter_no" TEXT NOT NULL DEFAULT '';
ALTER TABLE "tenants" ADD COLUMN IF NOT EXISTS "power_token" TEXT NOT NULL DEFAULT '';

-- payments
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "payment_mode" TEXT NOT NULL DEFAULT 'mpesa_send_money';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "receiving_mode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "charge_type" TEXT NOT NULL DEFAULT 'rent';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "rent_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "water_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "power_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "penalty_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "collection_mode" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "stk_push_request_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "intake_row_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "payments" ADD COLUMN IF NOT EXISTS "submission_id" TEXT NOT NULL DEFAULT '';

-- remittances
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "collection_mode" TEXT NOT NULL DEFAULT 'agency_collected_remit';
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "payout_batch_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "commission_base" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "expenses_amount" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "net_landlord_payable" DOUBLE PRECISION NOT NULL DEFAULT 0;
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "approval_status" TEXT NOT NULL DEFAULT 'approved';
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "approved_by_user_id" TEXT NOT NULL DEFAULT '';
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "approved_by_name" TEXT NOT NULL DEFAULT '';
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "approved_at" TEXT NOT NULL DEFAULT '';
ALTER TABLE "remittances" ADD COLUMN IF NOT EXISTS "rejection_reason" TEXT NOT NULL DEFAULT '';

-- ---------------------------------------------------------------------------
-- Receiving accounts (multi-rail)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "agency_receiving_accounts" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "rail" TEXT NOT NULL DEFAULT 'paybill',
  "label" TEXT NOT NULL DEFAULT '',
  "business_no" TEXT NOT NULL DEFAULT '',
  "account_no" TEXT NOT NULL DEFAULT '',
  "account_ref_rule" TEXT NOT NULL DEFAULT '',
  "bank_name" TEXT NOT NULL DEFAULT '',
  "bank_code" TEXT NOT NULL DEFAULT '',
  "bank_account_name" TEXT NOT NULL DEFAULT '',
  "bank_account_number" TEXT NOT NULL DEFAULT '',
  "is_default" BOOLEAN NOT NULL DEFAULT FALSE,
  "stk_capable" BOOLEAN NOT NULL DEFAULT FALSE,
  "active" BOOLEAN NOT NULL DEFAULT TRUE,
  "notes" TEXT NOT NULL DEFAULT '',
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "updated_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_receiving_accounts_agency" ON "agency_receiving_accounts"("agency_id","rail");
CREATE INDEX IF NOT EXISTS "idx_receiving_accounts_default" ON "agency_receiving_accounts"("agency_id","is_default");

-- ---------------------------------------------------------------------------
-- STK Push requests
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "stk_push_requests" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "plot_id" TEXT NOT NULL DEFAULT '',
  "tenant_id" TEXT NOT NULL DEFAULT '',
  "charge_type" TEXT NOT NULL DEFAULT 'rent',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "phone" TEXT NOT NULL DEFAULT '',
  "destination" TEXT NOT NULL DEFAULT 'paybill',
  "destination_ref" TEXT NOT NULL DEFAULT '',
  "account_reference" TEXT NOT NULL DEFAULT '',
  "fallback_mode" TEXT NOT NULL DEFAULT 'stk',
  "status" TEXT NOT NULL DEFAULT 'pending',
  "merchant_request_id" TEXT NOT NULL DEFAULT '',
  "checkout_request_id" TEXT NOT NULL DEFAULT '',
  "result_code" TEXT NOT NULL DEFAULT '',
  "result_desc" TEXT NOT NULL DEFAULT '',
  "mpesa_receipt_number" TEXT NOT NULL DEFAULT '',
  "payment_id" TEXT NOT NULL DEFAULT '',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "last_queried_at" TIMESTAMPTZ,
  "requested_by_name" TEXT NOT NULL DEFAULT '',
  "completed_at" TIMESTAMPTZ,
  "notes" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
DROP INDEX IF EXISTS "uq_stk_checkout_request";
CREATE UNIQUE INDEX IF NOT EXISTS "uq_stk_checkout_request" ON "stk_push_requests"("agency_id","checkout_request_id") WHERE "checkout_request_id" <> '';
CREATE INDEX IF NOT EXISTS "idx_stk_agency_status" ON "stk_push_requests"("agency_id","status");
CREATE INDEX IF NOT EXISTS "idx_stk_agency_tenant" ON "stk_push_requests"("agency_id","tenant_id");
CREATE INDEX IF NOT EXISTS "idx_stk_receipt" ON "stk_push_requests"("agency_id","mpesa_receipt_number");

-- ---------------------------------------------------------------------------
-- Landlord payout batches
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "landlord_payout_batches" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "plot_id" TEXT NOT NULL DEFAULT '',
  "landlord_name" TEXT NOT NULL DEFAULT '',
  "landlord_phone" TEXT NOT NULL DEFAULT '',
  "billing_period" TEXT NOT NULL DEFAULT '',
  "collection_mode" TEXT NOT NULL DEFAULT 'agency_collected_remit',
  "gross_collected" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "rent_collected" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "commission_rate" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "commission_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "expenses_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "net_landlord_payable" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "payout_rail" TEXT NOT NULL DEFAULT '',
  "payout_destination" TEXT NOT NULL DEFAULT '',
  "reference_code" TEXT NOT NULL DEFAULT '',
  "paid_at" TEXT NOT NULL DEFAULT '',
  "approved_by_user_id" TEXT NOT NULL DEFAULT '',
  "approved_by_name" TEXT NOT NULL DEFAULT '',
  "approved_at" TEXT NOT NULL DEFAULT '',
  "rejection_reason" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_payout_batch_plot_period" ON "landlord_payout_batches"("agency_id","plot_id","billing_period");
CREATE INDEX IF NOT EXISTS "idx_payout_batch_agency_status" ON "landlord_payout_batches"("agency_id","status");

-- ---------------------------------------------------------------------------
-- Bulk pasted payment lines (auto-match + verification)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "payment_intake_rows" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "batch_id" TEXT NOT NULL DEFAULT '',
  "raw_line" TEXT NOT NULL DEFAULT '',
  "mpesa_code" TEXT NOT NULL DEFAULT '',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "sender_name" TEXT NOT NULL DEFAULT '',
  "sender_phone" TEXT NOT NULL DEFAULT '',
  "account_reference" TEXT NOT NULL DEFAULT '',
  "payment_date" TEXT NOT NULL DEFAULT '',
  "detected_rail" TEXT NOT NULL DEFAULT '',
  "matched_tenant_id" TEXT NOT NULL DEFAULT '',
  "matched_plot_id" TEXT NOT NULL DEFAULT '',
  "matched_tenant_name" TEXT NOT NULL DEFAULT '',
  "match_strategy" TEXT NOT NULL DEFAULT 'none',
  "status" TEXT NOT NULL DEFAULT 'unmatched',
  "reasons" TEXT NOT NULL DEFAULT '',
  "ledger_amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "payment_id" TEXT NOT NULL DEFAULT '',
  "submitted_by_role" TEXT NOT NULL DEFAULT 'admin',
  "submitted_by_name" TEXT NOT NULL DEFAULT '',
  "reviewed_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_intake_agency_code_hash" ON "payment_intake_rows"("agency_id","mpesa_code","raw_line");
CREATE INDEX IF NOT EXISTS "idx_intake_agency_status" ON "payment_intake_rows"("agency_id","status");
CREATE INDEX IF NOT EXISTS "idx_intake_batch" ON "payment_intake_rows"("batch_id");

-- ---------------------------------------------------------------------------
-- 3-stage receipt transition log (idempotency + rejection notices)
-- ---------------------------------------------------------------------------
CREATE TABLE IF NOT EXISTS "receipt_stage_events" (
  "id" TEXT PRIMARY KEY,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "payment_id" TEXT NOT NULL DEFAULT '',
  "submission_id" TEXT NOT NULL DEFAULT '',
  "stage" TEXT NOT NULL,
  "previous_stage" TEXT NOT NULL DEFAULT '',
  "actor_role" TEXT NOT NULL DEFAULT '',
  "actor_name" TEXT NOT NULL DEFAULT '',
  "note" TEXT NOT NULL DEFAULT '',
  "verification_code" TEXT NOT NULL DEFAULT '',
  "notice_status" TEXT NOT NULL DEFAULT 'not_requested',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_receipt_stage_event" ON "receipt_stage_events"("agency_id","payment_id","stage","submission_id");
CREATE INDEX IF NOT EXISTS "idx_receipt_stage_payment" ON "receipt_stage_events"("payment_id");
CREATE INDEX IF NOT EXISTS "idx_receipt_stage_agency" ON "receipt_stage_events"("agency_id","stage");

