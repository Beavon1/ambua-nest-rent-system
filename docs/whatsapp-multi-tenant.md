# Multi-tenant WhatsApp routing, OTP step-up and sandbox channels

This document describes migration `0037_agency_whatsapp_channels.sql`, the
runtime code that uses it, and the deployment steps needed on Render.

The rule the whole feature enforces:

> An inbound WhatsApp event belongs to the agency that owns the Meta channel it
> arrived on. There is no "first agency", no default agency and no environment
> fallback. If nobody owns the number, the event is acknowledged and dropped.

## 1. What changed

| Layer | Change |
| --- | --- |
| Schema | `agency_whatsapp_channels` (one row per Meta channel), `whatsapp_otp_challenges` (tenant-bound step-up), `tenants.whatsapp_bsuid` (BSUID matching fallback). |
| Routing | `src/lib/whatsapp-channels.ts` resolves `phone_number_id` first, `waba_id` second, then (only for agencies with a legacy routing key) the `whatsapp_connections` row. |
| Sending | `resolveWhatsAppConfig` prefers an agency's own live channel, then its legacy connection, then — for the platform owner only — the deployment credentials. Every other agency stays in wa.me/queued mode. |
| Sandbox | `is_sandbox_only = true` blocks live invoices, balances, receipts, reports and OTPs (`sandboxBlocksLiveSend`), and financial questions get a polite notice instead of an answer. |
| Assistant | Read-only `get_my_invoice` and `get_my_balance` tools scoped to `(agencyId, tenantId)`; scouts and unverified callers receive no financial tool at all. |
| Admin UI | Settings → WhatsApp → **Channels**: attach, rotate the token, toggle routing and the sandbox flag. |

## 2. Three secrets, three jobs

| Secret | Purpose | Must never equal |
| --- | --- | --- |
| `WHATSAPP_TOKEN_ENC_KEY` | AES-256-GCM key for stored Meta access tokens (`v1.<key_version>.<iv>.<tag>.<ciphertext>`) | `META_APP_SECRET`, `WHATSAPP_APP_SECRET`, `WHATSAPP_OTP_HMAC_KEY`, `ASSISTANT_OTP_SECRET`, `WHATSAPP_CONFIG_KEY` |
| `WHATSAPP_OTP_HMAC_KEY` | HMAC of the 4-digit WhatsApp step-up codes | the token key, the webhook app secret, `ASSISTANT_OTP_SECRET` |
| `META_APP_SECRET` / `WHATSAPP_APP_SECRET` | `X-Hub-Signature-256` verification of webhook payloads | either key above |

Both keyed modules refuse a reused value and fail closed. The admin UI reports
`keyAvailable: false` with the variable name (never a value) so an operator can
fix it.

`WHATSAPP_TOKEN_ENC_KEY_VERSION` (default `1`) labels new ciphertexts so a
rotation can re-wrap rows without ambiguity. Rotation is forward-only: rows
keep the version that encrypted them and still decrypt.

## 3. Required Render environment variables

Add (or confirm) these on the `portal` web service:

```
WHATSAPP_TOKEN_ENC_KEY=<32+ random characters, e.g. `openssl rand -base64 48`>
WHATSAPP_TOKEN_ENC_KEY_VERSION=1
WHATSAPP_OTP_HMAC_KEY=<32+ different random characters>
META_APP_SECRET=<Meta app secret>            # or WHATSAPP_APP_SECRET
```

Then, per agency, connect the channel in **Settings → WhatsApp → Channels**
(owner only) with the Meta `phone_number_id`, the optional `waba_id`, the display
number and the access token. Leave **Sandbox only** ticked while testing.

Existing `WHATSAPP_CLOUD_ACCESS_TOKEN` / `WHATSAPP_PHONE_NUMBER_ID` credentials
are used for **the platform owner's own workspace only** — they are never a
fallback for another agency.

## 4. Deployment order

1. Deploy the branch. `src/db/bootstrap.ts` (build `2026-12-31.2`) creates
   `agency_whatsapp_channels`, `whatsapp_otp_challenges` and
   `tenants.whatsapp_bsuid` idempotently on the first request, in the guarded
   bootstrap transaction. No manual step is required.
2. If you prefer to run SQL by hand first, apply
   `drizzle/0037_agency_whatsapp_channels.sql` — every statement is
   `IF NOT EXISTS`, so replaying it is safe.
3. Set the environment variables above (Render → Environment → Save). The
   service restarts automatically.
4. Open **Settings → WhatsApp → Channels** and attach each Meta channel. The
   page reports `keyAvailable` if the token key is missing.
5. Point Meta's callback at `/api/whatsapp/webhook`. Per-agency routing works
   from the payload's `phone_number_id` / `waba_id`; the legacy
   `/api/whatsapp/webhook/<routing-key>` URL keeps working for agencies that
   already published it.
6. Send one test message from a sandbox channel: it must be answered with the
   sandbox notice for financial questions, and must never deliver an invoice.

## 5. Verification

```bash
npx tsc --noEmit
eslint .
npm run test:assistant-branding
npm run test:assistant-tools      # includes scripts/test-whatsapp-multitenant.ts
npm run test:marketplace
npm run check:ddl
```

`scripts/test-whatsapp-multitenant.ts` covers two-agency isolation
(Ambua Nest Realty vs. Hodari Homes), strict channel routing, unverified tool
withholding, scout vs. tenant RBAC, OTP step-up/lockout, sandbox blocking and the
absence of the old "first agency" fallbacks.

## 6. Operational notes

* An **inactive** channel stops routing but keeps its token, so switching it back
  on needs no re-entry.
* Rotating a token replaces the stored ciphertext immediately; the previous
  token is not retained anywhere.
* `whatsapp_otp_challenges` rows older than 30 days are deleted by the
  bootstrap — nothing references an expired challenge.
* Logs only ever contain channel ids, flags, key versions and last-four digits of
  a phone number. Tokens and full PII are never logged.
