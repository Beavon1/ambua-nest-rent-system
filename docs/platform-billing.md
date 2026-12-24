# Platform billing — agency payments to Till 9597373

Partner agencies pay Ambua Nest Realty **platform subscriptions, boosts and
custom invoices** into M-Pesa **Buy Goods Till 9597373** (registered under
**Beavon Atambo**) from `portal.ambuanestrealty.co.ke`, with automatic
server-side reconciliation. This module is separate from the tenant rent
rails (`stk_push_requests` / `mpesa_ingestion_events`): different payer,
different Till, different idempotency domain.

## Money flow

1. **Invoice** — an `agency_invoices` row (PENDING) is issued by the platform
   owner (any kind/amount) or self-served by the agency at the server-side
   plan price (Starter KES 1,000 · Pro KES 2,500 · Unlimited KES 5,000/mo).
2. **Intent** — `POST /api/payments/stk-push` creates a `payment_intents`
   row (PENDING → PAID/FAILED/EXPIRED), then sends Daraja Lipa na M-Pesa
   Online (`CustomerBuyGoodsOnline`, PartyB = Till 9597373,
   AccountReference = the 12-char payment reference). The response carries
   `CheckoutRequestID`. Without Daraja credentials the intent stays PENDING
   as a manual-Till intent and the portal shows Till instructions instead.
3. **Callback** — Daraja posts to `/api/webhooks/mpesa/stk-callback`. ONE
   transaction then: inserts `mpesa_transactions` (receipt **strictly
   unique**), marks the intent PAID, marks the invoice PAID with its
   receipt number minted, and activates/extends the agency plan. Retries
   are no-ops.
4. **Manual Till payments** — C2B validation logs the enquiry; C2B
   confirmation records the receipt and auto-matches by BillRefNumber
   (payment reference → invoice reference) or by a unique
   owner-phone + exact-amount open invoice. Anything else waits in the
   admin queue at `/super-admin` → *Reconciliation queue*.
5. **Receipt** — `/print/platform-receipt/:reference` (A4, `?thermal=1` for
   80mm) prints agency, Till, M-Pesa code and EAT timestamp.

Every webhook payload is logged verbatim in `mpesa_callbacks` before it is
acted on — including spoofed, insecure and malformed requests, which are marked
`rejected = true` with a `verification_status` and NEVER settle an invoice.

## Hardening & lifecycle (migration 0017)

- **Webhook guard order**: HTTPS transport → IP allowlist (`MPESA_CALLBACK_ALLOWED_IPS`)
  + proxy-header spoof check → timing-safe shared secret (`MPESA_CALLBACK_TOKEN`)
  → JSON Content-Type / 32 KB body cap → strict zod schema + semantic checks
  (receipt format, positive amount, Kenyan MSISDN, EAT TransTime, Till `9597373`).
  Accepted and rejected requests both write `raw_payload`, `raw_body_sha256`,
  `https_valid`, `ip_hash`, `token_valid`, `rejected`, `verification_status` and
  `rejection_reason` into `mpesa_callbacks`.
- **STK expiry / timeout**: `payment_intents.expires_at` (30 min for live STK,
  7 days for manual-Till fallback) plus a 5-minute callback grace. The lazy
  status read, the re-query route and `POST /api/cron/platform-billing` sweep
  stale PENDING intents to `EXPIRED`, then `TIMED_OUT` (with `timed_out_at`).
  A late *valid* callback with an M-Pesa receipt still settles — money received
  is never discarded; settlement remains one transaction keyed on the strictly
  unique `mpesa_receipt_number`.
- **Re-query**: the checkout modal's **Check Status / Re-query** button calls
  `POST /api/payments/:reference/requery` (12/min per agency+IP), which sweeps
  expiry and asks Daraja `stkpushquery` server-side.
- **Reconciliation audit trail**: `match` and `ignore` require a non-empty
  `reconciliationNote` (≥8 chars); `matched_by` comes from the session and
  `matched_at` from the server clock. Every action appends an immutable
  `reconciliation_audit_log` row (Postgres trigger blocks UPDATE/DELETE) inside
  the same transaction. `unmatch` reverses a MATCHED receipt **only** with an
  `auditReason`, appends a new audit row, returns the invoice to PENDING and
  revokes entitlements granted by that invoice.
- **Recurring monthly invoices**: `generateMonthlyInvoices()` creates one
  PENDING subscription invoice per partner agency per `YYYY-MM`
  (`uq_agency_invoices_agency_period`), with `due_at` and `grace_ends_at`
  (`BILLING_DUE_DAY`, `BILLING_GRACE_DAYS`). `sendBillingReminders()` fires
  due / overdue / final-grace stage hooks across SMS, WhatsApp and email,
  idempotently via `billing_reminders(invoice_id, stage, channel)`.
- **Feature entitlements**: listing boosts and extra caretaker seats are gated
  by `agency_invoices.status = 'PAID'` plus grace standing
  (`GET`/`POST /api/agency/entitlements`, HTTP 402 `ENTITLEMENT_REQUIRED` when
  degraded). Graceful degradation pauses *new* feature usage only: invoice
  history, PAID statuses and printable receipts are never hidden or locked.
- **Receipts**: `/print/platform-receipt/:reference` (`?thermal=1` for 80mm,
  `?thermal=58` for 58mm) consistently prints agency name, M-Pesa Till
  `9597373` (Beavon Atambo), `mpesa_receipt_number`, invoice reference and the
  EAT payment timestamp on A4 and both thermal widths.

## Security controls (migration 0018)

Building on 0017's webhook observability, the remaining controls are:

- **Server-side money integrity** — `POST /api/payments/stk-push` rejects any
  client-supplied `amount`, `currency`, `till`, `businessShortCode`, `partyB`,
  `accountReference`, `checkoutRequestId`, `merchantRequestId`, `status` or
  `mpesaReceiptNumber` with `400 CLIENT_AMOUNT_REJECTED`. Amount is read from
  `agency_invoices.amount`, currency is always `KES`, and the destination is
  always the configured Till. Agency self-service invoices ignore client
  amounts (server plan price list only).
- **Exact-amount settlement & review queue** — auto-settlement happens only
  when the received amount equals the invoice amount (≤1 cent tolerance).
  Partial payments (`partial_payment`), overpayments (`overpayment_review`)
  and kill-switch arrivals (`kill_switch`) are recorded as `UNMATCHED` for
  platform-owner review; they never auto-close an invoice.
- **Atomic binding / replay protection** — `CheckoutRequestID` and
  `MerchantRequestID` are bound to `payment_intents` via global partial-unique
  indexes; `callbackBindingMatches()` refuses conflicting IDs. `settleWithinTx`
  takes `SELECT … FOR UPDATE` locks on the intent and invoice, checks the
  binding and exact amount, and inserts the strictly unique
  `mpesa_receipt_number` row in the same transaction. Replayed callbacks are
  harmless no-ops.
- **Kill switch** — setting `MPESA_BILLING_KILL_SWITCH=true` (also `1`, `yes`,
  `on`, `paused`) immediately rejects STK Push initiation (`423
  BILLING_PAUSED`) at the edge and in the service, and parks all C2B/STK
  confirmations as `UNMATCHED (kill_switch)`. Manual reconciliation remains
  available so money already received is never lost.
- **Rate limits** — `/api/payments/*` (20 STK/min per agency+IP, 30 invoice
  writes/min, 90 status & receipt reads/min, 12 re-queries/min) and
  `/api/webhooks/mpesa/*` (120/min per IP) return `429 RATE_LIMITED` with
  `Retry-After`.
- **Fast 200 ACK + async settlement** — STK callback and C2B confirmation
  acknowledge immediately with HTTP 200 and perform idempotent settlement in
  Next.js `after()`, so Daraja never times out and retries are dedup-safe.
- **Multi-agency isolation (anti-IDOR)** — every invoice, payment intent,
  A4/thermal receipt and reconciliation read scopes by `agency_id` from the
  session cookie (cross-agency references return 404; unscoped reads return
  403). Admin C2B reconciliation and reversal routes require platform-owner
  elevation plus a real session id; every append-only
  `reconciliation_audit_log` row records immutable `actor_id`, `action`,
  `reason`, `ip` and `timestamp` (0017 trigger blocks UPDATE/DELETE).
- **Transport & CORS** — browser `Origin` is locked to
  `https://portal.ambuanestrealty.co.ke` and
  `https://www.ambuanestrealty.co.ke`; HSTS, `nosniff`, `Referrer-Policy`,
  CSP with `frame-ancestors 'none'` are set in both `next.config.ts` and
  `src/middleware.ts`. The env-configurable Safaricom IP allowlist
  (`MPESA_CALLBACK_ALLOWED_IPS`) is enforced at the edge and in the webhook
  guard. Outbound callback/gateway URLs pass an SSRF host allowlist
  (`validateOutboundUrl`) before Daraja or any fetch sees them.
- **Sessions** — short-lived access cookies (15 min admin / 60 min portal),
  rotating HttpOnly `ambua_refresh` cookie (12h admin / 30d portal), automatic
  client refresh on 401, family revocation on token reuse, and full revocation
  on logout. All cookies are `HttpOnly`, `SameSite=Lax`, `Secure` in prod.
- **Phones & PII** — Daraja MSISDNs must normalize strictly to
  `254XXXXXXXXX`; C2B hashed-phone lookup falls back to
  `agencies.owner_phone_hash` and `mpesa_transactions.phone_hash`
  (SHA-256). Application logs and audit summaries mask phones/secrets via
  `maskPii()` / `maskPhone()`. `purgeExpiredBillingPii()` and
  `redactAgencyBillingPii()` redact plaintext phones, sender names and raw
  payloads after 90 days or on workspace deletion while keeping financial
  evidence (receipt numbers, hashes, amounts, timestamps, immutable audit).
- **Branding** — all platform billing outputs use `Ambua Nest Realty`
  exclusively, with Till `9597373` (Beavon Atambo), `+254 722 712 935` and
  `eldorethousefinder.helpdesk@gmail.com`; the stale "Eldoret House Finder"
  trading name is cleared from live agency rows by migration 0018.

### B2C / refund separation

Till **9597373** (Beavon Atambo) is a **collection-only** Buy Goods Till
(`CustomerBuyGoodsOnline` / C2B). This module contains **no B2C disbursement,
no payout API and no automated refund endpoint** against that Till or its
Daraja shortcode. Refunds, if approved, are handled offline through the
platform's finance process from a separate paying account with dual approval
and a manually recorded M-Pesa refund reference — never by replaying or
editing a settlement callback. `unmatch` (reversal) only reverts an
*erroneous manual reconciliation match* of an unmatched receipt back to
`PENDING`; it does not move money and always appends an immutable audit row.

## Schema (see also `drizzle/0016_platform_billing.sql`)

| Table | Key guarantees |
| --- | --- |
| `agencies` (existing) | Workspace + plan; a settled subscription invoice activates `plan_tier`, `subscription_status`, `subscription_ends_at`, `max_units_limit`. |
| `agency_invoices` | `UNIQUE(reference)`; status PENDING/PAID/CANCELLED; `receipt_number` minted only on PAID. |
| `payment_intents` | `UNIQUE(reference)` (12-char payer reference + polling key); partial-unique `(agency, idempotency_key)` and `(agency, checkout_request_id)`; status PENDING/PAID/FAILED/EXPIRED. |
| `mpesa_transactions` | **`UNIQUE(mpesa_receipt_number)` — strict, no partial escape.** `agency_id/invoice_id/payment_intent_id` NULL while UNMATCHED. |
| `mpesa_callbacks` | Append-only raw payloads (STK + C2B validation/confirmation) with `raw_body_sha256`, `https_valid`, `token_valid`, `ip_hash`, `rejected`, `verification_status`, `rejection_reason`. |
| `reconciliation_audit_log` | Append-only, Postgres-trigger-immutable ledger of `MATCH` / `UNMATCH` / `IGNORE` with `matched_by`, `matched_at`, `reconciliation_note` and mandatory reversal `audit_reason`. |
| `agency_entitlements` / `agency_feature_usage` | PAID-invoice grants for `listing_boost` and `extra_caretaker_seats`, plus idempotent usage log. |
| `billing_reminders` | Idempotent per `(invoice_id, stage, channel)` SMS / WhatsApp / email hook delivery log. |

## Endpoints

| Route | Who | Purpose |
| --- | --- | --- |
| `POST /api/payments/stk-push` | Agency admin (own invoice) | Create intent + STK Push to Till 9597373 → `CheckoutRequestID`. `Idempotency-Key` header/body replays safely. Works on an expired trial (paying cures it). |
| `GET /api/payments/:reference/status` | Agency admin (own) / platform owner | Poll state; lazy-expires/times-out stale intents and lazily re-queries Daraja. Other agencies' references are 404. |
| `POST /api/payments/:reference/requery` | Agency admin (own) / platform owner | Rate-limited (12/min) server-side STK re-query + expiry sweep for the modal's **Check Status / Re-query** button. |
| `GET /api/payments/invoices` | Agency admin / platform owner | Invoice list (+ latest intent, public Till config). |
| `POST /api/payments/invoices` | Platform owner (any) · agency admin (own subscription, list price) | Issue an invoice. |
| `GET /api/payments/:reference/receipt` | Agency admin (own) / platform owner | Receipt DTO (409 until PAID). |
| `GET` / `POST /api/agency/entitlements` | Agency admin | View PAID-based feature entitlements / consume one unit (402 when degraded; `receiptsReadable: true` always). |
| `POST /api/webhooks/mpesa/stk-callback` | Daraja (guarded) | Strict schema + HTTPS/token/IP guard, raw-body log, atomic settlement. |
| `POST /api/webhooks/mpesa/c2b-validation` | Daraja (guarded) | Strict schema + guard + log, accept (no money recorded). |
| `POST /api/webhooks/mpesa/c2b-confirmation` | Daraja (guarded) | Strict schema + guard + log, record receipt, auto-match or queue. |
| `GET /api/admin/payments/reconciliation` | Platform owner | Unmatched/matched/ignored queue with candidate invoices. |
| `POST /api/admin/payments/reconciliation/:id` | Platform owner | `{action:"match",invoiceId,reconciliationNote}` settles; `{action:"ignore",reconciliationNote}` parks; `{action:"unmatch",auditReason}` reverses with audit entry. |
| `GET /api/admin/payments/reconciliation/audit` | Platform owner | Immutable reconciliation audit trail. |
| `POST /api/cron/platform-billing` | `CRON_SECRET` | Sweep expired intents, generate monthly invoices, send reminder hooks. |

## Environment checklist (all server-side; never `NEXT_PUBLIC_*`)

| Variable | Required for | Notes |
| --- | --- | --- |
| `MPESA_CONSUMER_KEY` / `MPESA_CONSUMER_SECRET` | STK Push | Daraja app credentials (same app as tenant STK). Unset → manual-Till fallback. |
| `MPESA_STK_PASSKEY` | STK Push | Lipa na M-Pesa Online passkey for the app. |
| `MPESA_PLATFORM_TILL` | optional | Defaults to `9597373`. Must equal the Buy Goods Till the Daraja app prompts against. |
| `MPESA_PLATFORM_TILL_OWNER` | optional | Defaults to `Beavon Atambo` (printed on receipts). |
| `MPESA_CALLBACK_TOKEN` | **recommended in production** | Shared secret carried as `?token=` on the three registered callback URLs (or `x-ambua-callback-token`). Timing-safe compared. Safaricom does not sign callbacks — this tokenised URL is the signature. |
| `MPESA_CALLBACK_ALLOWED_IPS` | optional | Comma list of exact IPv4/CIDR allowed to call webhooks. **Off by default on purpose**: Safaricom egress ranges rotate and are not published as a stable list; enable only with ranges confirmed in the Daraja portal, and keep the token on regardless. When set, disagreeing `x-forwarded-for` / `x-real-ip` headers are rejected as `ip_spoof_suspected`. |
| `MPESA_REQUIRE_HTTPS` | optional | Explicit `true`/`false` override; defaults to `true` in production. Rejects non-TLS callbacks with `insecure_transport` and logs them. |
| `MPESA_CALLBACK_TRUST_PROXY` | optional | Default `true` (first `x-forwarded-for` hop, cross-checked against `x-real-ip`). `false` trusts `x-real-ip` only. |
| `MPESA_BILLING_KILL_SWITCH` | emergency | `true` / `1` / `yes` / `on` / `paused` immediately pauses STK Push and auto-settlement; confirmed money queues for manual review. |
| `MPESA_ALLOWED_OUTBOUND_HOSTS` | optional | Comma-separated extra hostnames allowed by the SSRF guard for Daraja callback / reminder gateway URLs. |
| `CRON_SECRET` | **recommended in production** | Bearer secret for `POST /api/cron/platform-billing` (shared with `/api/cron/rent-ladder`). Run daily from an external scheduler. |
| `BILLING_DUE_DAY` / `BILLING_GRACE_DAYS` | optional | Recurring monthly invoice due day (default `5`) and grace days after due (default `7`). |
| `BILLING_REMINDER_CHANNELS` | optional | `sms,whatsapp,email` by default; subset to enable only selected hooks. |
| `BILLING_REMINDER_SMS_URL` / `BILLING_REMINDER_SMS_TOKEN` | optional | SMS gateway webhook (`POST {to,message,subject,invoiceReference,stage}`). Unset = hand-off `sms:` link recorded in `billing_reminders`. |
| `BILLING_REMINDER_EMAIL_URL` / `BILLING_REMINDER_EMAIL_TOKEN` | optional | Email gateway webhook (`POST {to,subject,body,invoiceReference,stage}`). Unset = `mailto:` hand-off recorded in `billing_reminders`. |
| `NEXT_PUBLIC_APP_URL` | recommended | `https://portal.ambuanestrealty.co.ke` — derives the three callback URLs (token appended automatically). Overrides: `MPESA_PLATFORM_STK_CALLBACK_URL`, `MPESA_PLATFORM_C2B_VALIDATION_URL`, `MPESA_PLATFORM_C2B_CONFIRMATION_URL`. |
| `MPESA_ENVIRONMENT` / `DARAJA_BASE_URL` | optional | `production` → `api.safaricom.co.ke`; anything else → sandbox. |

### Daraja portal setup (once)

1. On the Daraja app bound to Till **9597373**, use production credentials
   above (sandbox credentials prompt against sandbox tills — never mix).
2. Register the C2B URLs on the Till: validation →
   `https://portal.ambuanestrealty.co.ke/api/webhooks/mpesa/c2b-validation?token=<MPESA_CALLBACK_TOKEN>`,
   confirmation → `…/api/webhooks/mpesa/c2b-confirmation?token=<MPESA_CALLBACK_TOKEN>`
   (`POST` + `PUT` via “Register URL” / `c2b/v1/registerurl`).
3. STK callbacks need no registration — `CallBackURL` is sent per request
   (`…/api/webhooks/mpesa/stk-callback?token=…`).
4. Verify with the simulator (below), then a real KES 1 STK Push.

## Simulator

```bash
npm run simulate:mpesa-billing -- stk-paid --checkout-id ws_CO_… --amount 2500 --phone 254712345678
npm run simulate:mpesa-billing -- c2b --bill-ref ANB2612K7X9Q --amount 2500
npm run simulate:mpesa-billing -- duplicate --bill-ref ANB2612K7X9Q --amount 2500   # sent twice, credited once
npm run simulate:mpesa-billing -- c2b-unmatched --amount 777                       # lands in the admin queue
npm run test:platform-billing                                                        # pure-logic + hardening tests
npm run test:platform-billing-hardening                                              # replay/spoof/timeout/audit suite
```

## Security & reliability notes

- **Secrets never leave the server**: keys/passkey/token are env-only; APIs
  return only `till`, `tillOwner`, `configured`, `problems`.
- **Amount/Till integrity**: the client picks invoice + phone only; amount
  comes from the invoice row, destination is always the configured Till.
- **Agency isolation**: every agency-facing route resolves identity from
  the `ambua_session` cookie and scopes by `agency_id` (404, not 403, for
  foreign references). Platform-billing reads/writes are `admin`-only.
- **Idempotency**: client key → same intent; partial-unique checkout id →
  callback attaches once; receipt unique → money recorded once; manual
  match/ignore are one-shot (409 afterwards).
- **Atomicity**: settlement (transaction row + intent PAID + invoice PAID +
  receipt number + plan activation) is a single DB transaction; the raw
  callback log is written first so failures are replayable.
- **Failure behaviour**: understood callbacks answer 200 (Safaricom stops
  retrying); processing failures answer 500 and are safe to retry.
  Validation answers `ResultCode 0` even if logging fails, so a customer
  prompt is never blocked by our bookkeeping.
- **Amount mismatches**: neither partial nor overpaid callbacks auto-settle —
  both are recorded UNMATCHED (`partial_payment` / `overpayment_review`) with
  hints for platform-owner review.
- **Replay & spoof evidence**: every accepted and rejected callback has an
  append-only `mpesa_callbacks` row with the exact raw body and SHA-256 digest;
  `verification_status` distinguishes `token_invalid`, `ip_denied`,
  `ip_spoof_suspected`, `insecure_transport`, `schema_invalid`,
  `shortcode_mismatch`, `body_too_large` and `invalid_json`. None of these can
  mutate `agency_invoices`.
- **Degradation never hides receipts**: overdue accounts lose new
  boost/caretaker-seat usage (402 `ENTITLEMENT_REQUIRED`) but all invoices,
  receipts and payment screens remain readable.
