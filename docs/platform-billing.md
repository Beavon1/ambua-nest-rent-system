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
acted on.

## Schema (see also `drizzle/0016_platform_billing.sql`)

| Table | Key guarantees |
| --- | --- |
| `agencies` (existing) | Workspace + plan; a settled subscription invoice activates `plan_tier`, `subscription_status`, `subscription_ends_at`, `max_units_limit`. |
| `agency_invoices` | `UNIQUE(reference)`; status PENDING/PAID/CANCELLED; `receipt_number` minted only on PAID. |
| `payment_intents` | `UNIQUE(reference)` (12-char payer reference + polling key); partial-unique `(agency, idempotency_key)` and `(agency, checkout_request_id)`; status PENDING/PAID/FAILED/EXPIRED. |
| `mpesa_transactions` | **`UNIQUE(mpesa_receipt_number)` — strict, no partial escape.** `agency_id/invoice_id/payment_intent_id` NULL while UNMATCHED. |
| `mpesa_callbacks` | Append-only raw payloads (STK + C2B validation/confirmation) with token/IP audit fields. |

## Endpoints

| Route | Who | Purpose |
| --- | --- | --- |
| `POST /api/payments/stk-push` | Agency admin (own invoice) | Create intent + STK Push to Till 9597373 → `CheckoutRequestID`. `Idempotency-Key` header/body replays safely. Works on an expired trial (paying cures it). |
| `GET /api/payments/:reference/status` | Agency admin (own) / platform owner | Poll state; lazy-expires stale intents and lazily re-queries Daraja. Other agencies' references are 404. |
| `GET /api/payments/invoices` | Agency admin / platform owner | Invoice list (+ latest intent, public Till config). |
| `POST /api/payments/invoices` | Platform owner (any) · agency admin (own subscription, list price) | Issue an invoice. |
| `GET /api/payments/:reference/receipt` | Agency admin (own) / platform owner | Receipt DTO (409 until PAID). |
| `POST /api/webhooks/mpesa/stk-callback` | Daraja (guarded) | STK result → atomic settlement. |
| `POST /api/webhooks/mpesa/c2b-validation` | Daraja (guarded) | Log + accept (no money recorded). |
| `POST /api/webhooks/mpesa/c2b-confirmation` | Daraja (guarded) | Record receipt, auto-match or queue. |
| `GET /api/admin/payments/reconciliation` | Platform owner | Unmatched/matched queue with candidate invoices. |
| `POST /api/admin/payments/reconciliation/:id` | Platform owner | `{action:"match",invoiceId}` settles; `{action:"ignore"}` parks. One-shot (409 after). |

## Environment checklist (all server-side; never `NEXT_PUBLIC_*`)

| Variable | Required for | Notes |
| --- | --- | --- |
| `MPESA_CONSUMER_KEY` / `MPESA_CONSUMER_SECRET` | STK Push | Daraja app credentials (same app as tenant STK). Unset → manual-Till fallback. |
| `MPESA_STK_PASSKEY` | STK Push | Lipa na M-Pesa Online passkey for the app. |
| `MPESA_PLATFORM_TILL` | optional | Defaults to `9597373`. Must equal the Buy Goods Till the Daraja app prompts against. |
| `MPESA_PLATFORM_TILL_OWNER` | optional | Defaults to `Beavon Atambo` (printed on receipts). |
| `MPESA_CALLBACK_TOKEN` | **recommended in production** | Shared secret carried as `?token=` on the three registered callback URLs (or `x-ambua-callback-token`). Timing-safe compared. Safaricom does not sign callbacks — this tokenised URL is the signature. |
| `MPESA_CALLBACK_ALLOWED_IPS` | optional | Comma list of exact IPv4/CIDR allowed to call webhooks. **Off by default on purpose**: Safaricom egress ranges rotate and are not published as a stable list; enable only with ranges confirmed in the Daraja portal, and keep the token on regardless. |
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
npm run test:platform-billing                                                        # pure-logic tests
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
- **Amount mismatches**: underpayment never auto-settles (recorded
  UNMATCHED `amount_mismatch` with hints); overpayment settles and notes
  the excess as platform credit on the transaction row.
