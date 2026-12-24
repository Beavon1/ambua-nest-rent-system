-- ---------------------------------------------------------------------------
-- 0016 — Platform (agency) billing & M-Pesa Till payment automation.
--
-- Partner agencies pay Ambua Nest Realty platform subscriptions, boosts and
-- one-off invoices into M-Pesa Buy Goods Till 9597373 (Beavon Atambo), with
-- server-side reconciliation:
--
--   agency_invoices    money owed BY an agency TO the platform (one row per
--                      subscription period / boost / custom invoice). The
--                      existing `agencies` table is reused untouched — an
--                      invoice is workspace-scoped by `agency_id`.
--   payment_intents    one payable attempt against an invoice. `reference`
--                      is the short code the payer quotes (AccountReference on
--                      STK Push, BillRefNumber on a manual Till payment) and
--                      the portal's polling key. UNIQUE(reference); the
--                      client `idempotency_key` and Daraja
--                      `checkout_request_id` are unique per agency (partial,
--                      empty values exempt). Status vocabulary is the spec's:
--                      PENDING | PAID | FAILED | EXPIRED.
--   mpesa_transactions money actually received. STRICTLY UNIQUE on
--                      `mpesa_receipt_number` — there is intentionally no
--                      partial-index escape hatch, because a second credit
--                      for the same M-Pesa receipt is the exact failure this
--                      table exists to prevent. Rows are only ever inserted
--                      with a validated receipt number.
--   mpesa_callbacks    append-only raw payload log (STK + C2B validation +
--                      C2B confirmation) so every webhook is auditable and
--                      replayable; settlement itself is atomic in the
--                      service layer (`src/lib/platform-billing.ts`).
--
-- Additive and idempotent: replaying this file is safe, and the same DDL is
-- mirrored by the boot-time bootstrap (`src/db/bootstrap.ts`) and by the
-- Drizzle schema (`src/db/schema.ts`).
-- ---------------------------------------------------------------------------

CREATE TABLE IF NOT EXISTS "agency_invoices" (
  "id" TEXT PRIMARY KEY,
  "reference" TEXT NOT NULL,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "kind" TEXT NOT NULL DEFAULT 'subscription',
  "description" TEXT NOT NULL DEFAULT '',
  "plan_tier" TEXT NOT NULL DEFAULT '',
  "months" INTEGER NOT NULL DEFAULT 1,
  "billing_period" TEXT NOT NULL DEFAULT '',
  "amount" DOUBLE PRECISION NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'KES',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "due_at" TIMESTAMPTZ,
  "paid_at" TIMESTAMPTZ,
  "mpesa_receipt_number" TEXT NOT NULL DEFAULT '',
  "receipt_number" TEXT NOT NULL DEFAULT '',
  "receipt_generated_at" TIMESTAMPTZ,
  "payment_intent_id" TEXT NOT NULL DEFAULT '',
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "notes" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_agency_invoices_reference" ON "agency_invoices"("reference");
CREATE INDEX IF NOT EXISTS "idx_agency_invoices_agency_status" ON "agency_invoices"("agency_id","status");
CREATE INDEX IF NOT EXISTS "idx_agency_invoices_due" ON "agency_invoices"("status","due_at");

CREATE TABLE IF NOT EXISTS "payment_intents" (
  "id" TEXT PRIMARY KEY,
  "reference" TEXT NOT NULL,
  "agency_id" TEXT NOT NULL REFERENCES "agencies"("id") ON DELETE CASCADE,
  "invoice_id" TEXT NOT NULL REFERENCES "agency_invoices"("id") ON DELETE CASCADE,
  "amount" DOUBLE PRECISION NOT NULL,
  "currency" TEXT NOT NULL DEFAULT 'KES',
  "status" TEXT NOT NULL DEFAULT 'PENDING',
  "method" TEXT NOT NULL DEFAULT 'stk_push',
  "phone" TEXT NOT NULL DEFAULT '',
  "payer_name" TEXT NOT NULL DEFAULT '',
  "business_short_code" TEXT NOT NULL DEFAULT '9597373',
  "bill_ref_number" TEXT NOT NULL DEFAULT '',
  "checkout_request_id" TEXT NOT NULL DEFAULT '',
  "merchant_request_id" TEXT NOT NULL DEFAULT '',
  "mpesa_receipt_number" TEXT NOT NULL DEFAULT '',
  "idempotency_key" TEXT NOT NULL DEFAULT '',
  "result_code" TEXT NOT NULL DEFAULT '',
  "result_desc" TEXT NOT NULL DEFAULT '',
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "expires_at" TIMESTAMPTZ,
  "last_queried_at" TIMESTAMPTZ,
  "paid_at" TIMESTAMPTZ,
  "created_by_name" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_reference" ON "payment_intents"("reference");
-- Idempotency-key replay and Daraja callback matching. Partial so the many
-- intents created without a key / checkout id never collide with each other.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_agency_idempotency"
  ON "payment_intents"("agency_id","idempotency_key") WHERE "idempotency_key" <> '';
CREATE UNIQUE INDEX IF NOT EXISTS "uq_payment_intents_agency_checkout"
  ON "payment_intents"("agency_id","checkout_request_id") WHERE "checkout_request_id" <> '';
CREATE INDEX IF NOT EXISTS "idx_payment_intents_agency_status" ON "payment_intents"("agency_id","status");
CREATE INDEX IF NOT EXISTS "idx_payment_intents_invoice" ON "payment_intents"("invoice_id","created_at");
CREATE INDEX IF NOT EXISTS "idx_payment_intents_receipt" ON "payment_intents"("agency_id","mpesa_receipt_number");

CREATE TABLE IF NOT EXISTS "mpesa_transactions" (
  "id" TEXT PRIMARY KEY,
  "mpesa_receipt_number" TEXT NOT NULL,
  "agency_id" TEXT REFERENCES "agencies"("id") ON DELETE SET NULL,
  "invoice_id" TEXT REFERENCES "agency_invoices"("id") ON DELETE SET NULL,
  "payment_intent_id" TEXT REFERENCES "payment_intents"("id") ON DELETE SET NULL,
  "amount" DOUBLE PRECISION NOT NULL,
  "phone" TEXT NOT NULL DEFAULT '',
  "sender_name" TEXT NOT NULL DEFAULT '',
  "bill_ref_number" TEXT NOT NULL DEFAULT '',
  "business_short_code" TEXT NOT NULL DEFAULT '',
  "transaction_type" TEXT NOT NULL DEFAULT 'c2b',
  "trans_time" TIMESTAMPTZ,
  "match_status" TEXT NOT NULL DEFAULT 'UNMATCHED',
  "match_reason" TEXT NOT NULL DEFAULT '',
  "reconciled_by_name" TEXT NOT NULL DEFAULT '',
  "reconciled_at" TIMESTAMPTZ,
  "notes" TEXT NOT NULL DEFAULT '',
  "raw_payload" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updated_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
-- The dedup guarantee: one M-Pesa receipt can credit the platform once, ever.
CREATE UNIQUE INDEX IF NOT EXISTS "uq_mpesa_transactions_receipt" ON "mpesa_transactions"("mpesa_receipt_number");
CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_status" ON "mpesa_transactions"("match_status","created_at");
CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_agency" ON "mpesa_transactions"("agency_id","created_at");
CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_phone" ON "mpesa_transactions"("phone");
CREATE INDEX IF NOT EXISTS "idx_mpesa_transactions_billref" ON "mpesa_transactions"("bill_ref_number");

CREATE TABLE IF NOT EXISTS "mpesa_callbacks" (
  "id" TEXT PRIMARY KEY,
  "kind" TEXT NOT NULL DEFAULT 'stk_callback',
  "checkout_request_id" TEXT NOT NULL DEFAULT '',
  "merchant_request_id" TEXT NOT NULL DEFAULT '',
  "mpesa_receipt_number" TEXT NOT NULL DEFAULT '',
  "bill_ref_number" TEXT NOT NULL DEFAULT '',
  "phone" TEXT NOT NULL DEFAULT '',
  "amount" DOUBLE PRECISION NOT NULL DEFAULT 0,
  "result_code" TEXT NOT NULL DEFAULT '',
  "result_desc" TEXT NOT NULL DEFAULT '',
  "business_short_code" TEXT NOT NULL DEFAULT '',
  "raw_payload" TEXT NOT NULL,
  "ip_hash" TEXT NOT NULL DEFAULT '',
  "token_valid" BOOLEAN NOT NULL DEFAULT FALSE,
  "processed" BOOLEAN NOT NULL DEFAULT FALSE,
  "payment_intent_id" TEXT REFERENCES "payment_intents"("id") ON DELETE SET NULL,
  "mpesa_transaction_id" TEXT REFERENCES "mpesa_transactions"("id") ON DELETE SET NULL,
  "error" TEXT NOT NULL DEFAULT '',
  "created_at" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS "idx_mpesa_callbacks_receipt" ON "mpesa_callbacks"("mpesa_receipt_number");
CREATE INDEX IF NOT EXISTS "idx_mpesa_callbacks_checkout" ON "mpesa_callbacks"("checkout_request_id");
CREATE INDEX IF NOT EXISTS "idx_mpesa_callbacks_kind_created" ON "mpesa_callbacks"("kind","created_at");
