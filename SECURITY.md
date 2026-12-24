# Security model

This document describes how authorization works after the hardening pass, what to
verify, and the trade-offs that remain.

## 1. Identity: server-side sessions only

* An access session is a random 32-byte token in the cookie `ambua_session`
  (`HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`).
* The database stores **only** `sha256(token)` (`auth_sessions.token_hash`), so a
  database leak cannot be replayed against the app.
* Short access TTLs: admin 15 min, portal (landlord/caretaker/tenant) 60 min.
  The rotating refresh cookie `ambua_refresh` (HttpOnly, SameSite=Lax, Secure
  in prod) lasts 12 h for admin and 30 days for portals.
  `POST /api/auth/refresh` rotates both tokens on every use, keeps a
  `family_id`, and revokes the entire family if an already-rotated refresh
  token is replayed (theft detection). `SessionRefreshProvider` retries any
  same-origin API 401 once after a successful refresh.
* Logout (`DELETE /api/auth/session`) revokes the entire refresh family and
  clears both cookies; revoking a scope (`revokeSessionsForScope`) revokes all
  its families.
* Sessions carry their scope: `agency_id`, `landlord_name`, `caretaker_name`,
  `tenant_id`.

**No request header or body field can establish identity.** `resolveActorContext()`
(`src/lib/rbac.ts`) reads the cookie and nothing else; `src/lib/role-headers.ts` is
kept only so old components still compile, and is documented as deprecated. Header
spoofing (`x-ambua-role: admin`) returns 401/403, never admin access.

## 2. Authorization: fail-closed

`resolveActorContext()` → `requireAuth()` → `requireActorScope()` → `requireRoles()`
→ `assertSameAgency()` / `assertPlotScope()` / `assertTenantScope()`.

| Situation | Result |
| --- | --- |
| No/expired/revoked session | **401** |
| Role not allowed on the route | **403** |
| Record outside the actor's agency | **403** |
| Scoped role (landlord/caretaker/tenant) with an empty scope | **403** |
| Caretaker opening another caretaker's plot/tenant/inspection/notice/photo | **403** (404 for unknown IDs) |
| Landlord opening another landlord's plot | **403** |
| Tenant opening another tenant's record | **403** |
| Plot referenced by an ID request that does not exist | **404** |

Every list endpoint filters in SQL (`inArray(plotId, allowedPlotIds)`) rather than
filtering in the browser, and the workspace payload is built from the session scope
(`getWorkspacePayload(period, agencyId, {role, landlordName, caretakerName, tenantId, actorName})`).

### What a portal payload can contain

| Role | Plots | Tenants | Money | Other |
| --- | --- | --- | --- | --- |
| Admin | all (agency) | all | full | everything |
| Landlord | own only | own plots | own commission basis | their summaries; no agency-wide KPIs |
| Caretaker | `caretaker_name` **exact match** only; unassigned plots excluded | own plots | commission/net forced to `0` | no remittances, bank messages, management letters, backups, audit logs, agency list; tenant messages limited to own plots; AI logs matched to the signed-in caretaker |
| Tenant | their plot only, with rent figures zeroed | their own record only | payments/agreements/inspections/notices of their tenancy only | no remittances, bank messages, letters, backups, audit logs |

KPIs (`kpis`) are recomputed from the scoped collections for non-admin sessions, so a
portal never receives agency-wide collection totals.

## 3. Credentials

* Portal codes: `ANR-XXXX-XXXX`, 40 bits of entropy from `crypto.randomBytes`, hashed
  with SHA-256, compared with `timingSafeEqual`, expiry optional, revocable. The
  plaintext is returned exactly once (at mint time) and is never retrievable again.
* Login throttling: 8 failed attempts / 5 min / IP (`checkRateLimit`), plus 20 POSTs /
  5 min / IP on public signing endpoints.
* `ADMIN_ACCESS_CODE` is re-hashed on every boot; changing it revokes all other admin
  codes (and their sessions).
* No credential, session token, or password is ever logged. `auth_events` records
  role, scope and outcome only (plus a hash of the IP).

## 4. Transport & browser hardening

`next.config.ts` sets, for every response:

* `Content-Security-Policy` (`default-src 'self'`, `frame-ancestors 'none'`,
  `object-src 'none'`, `base-uri 'self'`, `form-action 'self'`)
* `Strict-Transport-Security` (production only)
* `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`
* `Referrer-Policy: strict-origin-when-cross-origin`
* `Permissions-Policy: camera=(), microphone=(), geolocation=(), payment=()`
* `Cache-Control: no-store` on `/api/*`

`src/middleware.ts` also sets the HSTS/nosniff/Referrer-Policy/CSP headers on
edge-generated responses, locks browser `Origin` on `/api/*` to
`https://portal.ambuanestrealty.co.ke` and `https://www.ambuanestrealty.co.ke`,
enforces the env-configured Safaricom callback IP allowlist
(`MPESA_CALLBACK_ALLOWED_IPS`) at the edge, and rejects new STK Push requests
immediately when `MPESA_BILLING_KILL_SWITCH` is on (423). Outbound URLs
(Daraja callbacks, reminder gateways) pass the SSRF host allowlist in
`src/lib/platform-billing-security.ts`.

`src/middleware.ts` redirects anonymous visitors of `/` and `/portal*` to
`/login?next=…`. It is a UX gate only — real checks happen per request.

**TLS:** `src/db/index.ts` no longer unconditionally disables certificate
verification. Set `DATABASE_SSL_CA` (PEM, `\n` allowed) to enable full verification;
`DATABASE_SSL_REJECT_UNAUTHORIZED=true|false` overrides. Without a CA the previous
behaviour is preserved so existing Render deployments keep connecting, and a warning
is logged at startup.

## 4b. Money paths: idempotency, review queue, audit

**M-Pesa ingestion** (`src/lib/mpesa-reconcile.ts`)

* Each confirmation is stored once in `mpesa_ingestion_events`. Uniqueness is
  enforced at the database level with two partial unique indexes:
  `(agency_id, mpesa_receipt_number)` and `(agency_id, fallback_hash)`, both
  restricted to non-empty values. A retried callback or re-pasted SMS hits the
  index and is answered as a duplicate (`200 {duplicate:true}` for Safaricom,
  `409` for the paste UI) — never as a second ledger row.
* Auto-posting requires **both** a unique unit/account reference and a sender
  phone that matches the tenant's number on file. Everything else is queued:
  unmatched reference, ambiguous reference, unit with no phone, missing sender
  phone, phone mismatch, non-positive amount, vacated tenant.
* The ledger insert is also guarded by a SELECT on `(agency_id, mpesa_code)` and
  on the message hash, plus a conditional unique index
  `uq_payments_agency_mpesa_code` (created only when existing data has no
  duplicates). A `23505` from any of these is treated as "already posted".
  Voided rows and the extra lines of a split payment (`split_parent_id`) are
  exempt from the index; the original line still reserves the code.
* Caretaker pastes stay in `pending_approval` (`mpesa_submissions`) and only
  reach the ledger through admin approval, which also settles the ingestion
  event and writes an audit row.

**Audit trail** (`src/lib/audit.ts` → `audit_logs`)

Recorded with actor, portal, scope, target, concise before/after and timestamp:
access-code minting and revocation, manual payment creation, payment deletion,
M-Pesa submission approval/rejection, needs-review assignment/dismissal,
commission-rate changes, tenant status and phone changes, message logging, CSV
exports. Audit writes never throw (a logging failure cannot break the business
operation) and are visible in *Dashboard → Audit Trail* and
`GET /api/audit-logs?format=csv`.

**Phone numbers** (`src/lib/phone.ts`) are stored canonically as
`254XXXXXXXXX` on create/update (tenants, plot landlord/caretaker phones,
message recipients). Matching and imports accept `07…`, `01…`, `+254…`,
`254…`, `00254…` with spaces or dashes; anything that is not a Kenyan number is
kept verbatim rather than destroyed, and simply never matches.

**CSV exports** (`/api/export/[kind]`) are scoped with `getAccessiblePlotIds`,
quoted per RFC 4180, prefixed with a UTF-8 BOM, and neutralise spreadsheet
formula injection (`=`, `+`, `-`, `@`) in user-supplied text.

**WhatsApp webhook** — `GET` handshake requires `WHATSAPP_VERIFY_TOKEN` (503 in
production when unset). `POST` verifies `X-Hub-Signature-256` with
`WHATSAPP_APP_SECRET` when configured. Inbound message ids are inserted into
`whatsapp_messages` under a unique `(agency_id, wa_message_id)` index *before*
the AI runs, so retries are ignored; status callbacks are applied only when they
move a message forward (`delivered` cannot become `sent`).

## 4c. Notices, water bills and the 24-hour window

**Who may do what.** Creating or re-serving a notice to vacate is an
admin/landlord action, plot-scoped by `assertPlotScope`; a caretaker or tenant
session gets 403. Water balances may be edited by admin/caretaker for their own
plots; tenants can only read their own reminders. Every route resolves identity
from the session cookie only.

**Documents are evidence.** `notice_ref` is unique per workspace
(`(agency_id, notice_ref)`), the unit label and arrears snapshot are frozen at
issue time, and status transitions are one-way per the table in
`src/lib/evictions.ts` — a `remedied` or `vacated` notice cannot be flipped back
to `sent`, so the register cannot be rewritten to hide that a breach was cured.

**No unlawful threats in generated text.** The notice body deliberately
disclaims disconnection of water/electricity, changing locks and any other
self-help measure, and states that possession is recovered in accordance with
the law. The logic suite asserts the absence of threat phrasing, so a future edit
cannot quietly reintroduce it.

**Meta 24-hour policy.** Free-form text is only sent when the tenant messaged in
the last 24 hours (read from `whatsapp_messages`); otherwise the approved Utility
template is used, and a `131047` rejection triggers one automatic template
retry. Template parameters are single-line, length-capped, and the rendered text
is stored in the delivery log so the log stays readable.

**Water reminders** are recorded in `water_reminders` (including hand-delivered
copies, `delivery_channel = 'copied'`), mirrored into `whatsapp_messages`, and
audited as `water_reminder_sent` / `water_reminders_bulk_sent`. Clearing an
account marks every outstanding reminder `settled`, so an arrears list cannot go
stale after payment.

**Payment routing is data, not code.** Water Paybill numbers live on the plot and
per-unit accounts live on the tenant; only an admin may change them
(`plot_water_paybill_updated`), a caretaker may edit balances and the unit
account for their own plots (`tenant_water_balance_updated`), and every reminder
records the resolved business/account in its audit metadata so a payment dispute
can be traced to the exact account the tenant was told to use.

## 4d. Retention, deletion and incident response

**Retention / deletion hooks** (`src/lib/platform-billing.ts` →
`purgeExpiredBillingPii()` / `redactAgencyBillingPii()`, invoked by the daily
`/api/cron/platform-billing` sweep): plaintext payer phones, sender names and
raw callback payloads are redacted after 90 days or on workspace deletion,
consistent with the platform's account-deletion policy. Financial evidence
(amounts, M-Pesa receipt numbers, SHA-256 phone/digest hashes, timestamps and
append-only reconciliation audit rows) is retained for dispute resolution and
statutory record-keeping; no receipt or audit trail is silently erased.

**Concise incident / breach runbook**

1. **Contain money paths first** — set `MPESA_BILLING_KILL_SWITCH=true` in the
   deploy environment (takes effect at the edge on the next request, no deploy
   needed). STK Push stops (423) and C2B/STK confirmations queue as UNMATCHED
   `kill_switch` instead of settling invoices. Keep manual review open for
   funds already received.
2. **Revoke credentials** — rotate `MPESA_CALLBACK_TOKEN`,
   `MPESA_CONSUMER_SECRET`, `MPESA_STK_PASSKEY`, `CRON_SECRET` and any exposed
   account passwords; revoke affected sessions in `auth_sessions`
   (`revokeSessionsForScope` / `revokeSessionFamily`); re-register Daraja C2B
   URLs with the new token.
3. **Preserve evidence** — `mpesa_callbacks` and `reconciliation_audit_log`
   are append-only; export their rows, `auth_events`, `audit_logs` and the
   affected invoice/intent/receipt ids before any cleanup. Do NOT edit audit
   rows (trigger blocks UPDATE/DELETE).
4. **Assess scope** — cross-check `verification_status`, `ip_hash`,
   `actor_id`/`ip`/`timestamp` on reconciliation actions, and any cross-agency
   403/404 or CORS 403 spikes. Note that phone hashes allow PII-safe joins
   without exposing raw numbers.
5. **Notify & record** — follow the Kenya Data Protection Act breach-notification
   duty to the Office of the Data Protection Commissioner and affected data
   subjects where personal data was exposed; log the timeline and remediation
   in the incident record. Only unset the kill switch after reconciliation
   queue review and verification of a real KES 1 STK + C2B test payment.

## 5. Known limitations (tracked, not fixed here)

1. **Money is `DOUBLE PRECISION`.** Float arithmetic can drift by cents; a move to
   integer minor units is a data migration and is deliberately out of scope.
2. **No unique `(agency_id, mpesa_code)` constraint** — duplicate M-Pesa submissions
   are still possible at the database level.
3. **Hard deletes** remain on some admin-only resources.
4. **Demo seed** still runs on an empty database (`src/db/bootstrap.ts`); point a new
   deployment at an empty database knowingly, or clear the demo rows.
5. **Shared-channel notifications** are filtered by name matching; a notification that
   names nobody is visible to the whole role. Proper fix: add `plot_id` to
   `system_notifications`.
6. **CSP allows `'unsafe-inline'`** for scripts/styles because Next.js injects inline
   bootstrap markup. Moving to nonces is a follow-up.
7. **Daraja callbacks are unsigned.** Safaricom does not sign C2B callbacks; set
   `MPESA_CALLBACK_TOKEN` and register the callback URL with `?token=…` to add a
   shared secret. Without it, an attacker who guesses the URL could inject a
   confirmation — it would still land in the review queue unless the receipt,
   unit reference and sender phone all match.
8. **`payments` may still contain pre-existing duplicate M-Pesa codes.** The
   unique index is skipped (with a log line) when such rows exist rather than
   deleting money records. Clean them up in a planned window if you see the
   warning in the boot logs.
9. **Notices are not electronically acknowledged.** There is no tenant
   read-receipt beyond Meta's `delivered`/`read` status; a printed copy still
   needs a hand-written signature, and the register records only that a copy was
   produced (`delivery_channel = 'printed'`).
10. **Water is entered, not metered.** `current_water_bill` is typed in by the
    plot office; the system does not read meters or reconcile water against a
    county bill. Total water due is a straightforward sum, kept out of the rent
    ledger so it cannot affect the 5% commission base.

## 6. Verification

```bash
npm install
npm run typecheck     # clean
npm run build         # clean
```

With a database reachable at `DATABASE_URL`, start the app (`npm run dev`) and run:

```bash
BASE=http://localhost:3000

# 1. Anonymous access is refused (expect 401 on each)
for p in /api/workspace /api/plots /api/tenants /api/payments /api/agency \
         /api/workspaces /api/reminders /api/notifications; do
  printf "%-22s %s\n" "$p" "$(curl -s -o /dev/null -w '%{http_code}' $BASE$p)"
done

# 2. Header spoofing does not authenticate (expect 401)
curl -s -o /dev/null -w '%{http_code}\n' \
  -H 'x-ambua-role: admin' -H 'x-ambua-agency-id: whatever' $BASE/api/workspace

# 3. Unauthenticated shell redirects to the login gate
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' $BASE/
curl -s -o /dev/null -w '%{http_code} %{redirect_url}\n' $BASE/portal/caretaker

# 4. Security headers are present
curl -s -D - -o /dev/null $BASE/login | grep -iE \
  'content-security-policy|x-frame-options|x-content-type-options|referrer-policy|permissions-policy|strict-transport-security'

# 5. Log in as admin (code from ADMIN_ACCESS_CODE or the boot log)
curl -s -c /tmp/cj -H 'Content-Type: application/json' \
  -d '{"code":"ANR-XXXX-XXXX"}' $BASE/api/auth/login
curl -s -b /tmp/cj $BASE/api/auth/session      # role/scope/expiry

# 6. Mint a caretaker code for caretaker "Daniel", then sign in with it
curl -s -b /tmp/cj -H 'Content-Type: application/json' \
  -d '{"role":"caretaker","caretakerName":"Daniel","label":"Test"}' \
  $BASE/api/auth/access-codes                     # copy portalCode + url
curl -s -c /tmp/ck -H 'Content-Type: application/json' \
  -d '{"code":"<portalCode>"}' $BASE/api/auth/login
curl -s -b /tmp/ck $BASE/api/workspace | head -c 400   # only Daniel's plots

# 7. Caretaker isolation (expect 403/404 on a foreign plot id)
FOREIGN=$(curl -s -b /tmp/cj $BASE/api/plots | python3 -c \
  'import json,sys;d=json.load(sys.stdin);print([p["id"] for p in d if p.get("caretakerName")!="Daniel"][0])')
curl -s -b /tmp/ck -o /dev/null -w '%{http_code}\n' $BASE/api/plots/$FOREIGN

# 8. Caretaker cannot reach admin-only surfaces (expect 403)
for p in /api/reminders /api/workspaces /api/management-letters; do
  printf "%-26s %s\n" "$p" "$(curl -s -b /tmp/ck -o /dev/null -w '%{http_code}' $BASE$p)"
done

# 9. Sign out invalidates the cookie
curl -s -b /tmp/ck -X DELETE $BASE/api/auth/session
curl -s -b /tmp/ck -o /dev/null -w '%{http_code}\n' $BASE/api/workspace   # 401

# 10. Health check still answers
curl -s $BASE/api/health

# 11. M-Pesa callback is idempotent (run twice with the same receipt)
PAYLOAD='{"mpesaReceiptNumber":"TEST123456","amount":5000,"senderPhone":"0712345678","accountReference":"A1"}'
curl -s -H 'Content-Type: application/json' -d "$PAYLOAD" $BASE/api/mpesa/webhook   # duplicate=false
curl -s -H 'Content-Type: application/json' -d "$PAYLOAD" $BASE/api/mpesa/webhook   # duplicate=true

# 12. Needs Review queue (admin) and audit trail (admin)
curl -s -b /tmp/cj "$BASE/api/mpesa/review?status=needs_review"
curl -s -b /tmp/cj "$BASE/api/audit-logs?limit=5"
curl -s -b /tmp/cj -o /dev/null -w '%{http_code}\n' "$BASE/api/audit-logs?format=csv"   # 200 text/csv

# 13. Portals cannot reach the review queue or audit trail (expect 403)
curl -s -b /tmp/ck -o /dev/null -w '%{http_code}\n' $BASE/api/mpesa/review
curl -s -b /tmp/ck -o /dev/null -w '%{http_code}\n' $BASE/api/audit-logs

# 14. Notices and water reminders are admin/landlord only (expect 403 for caretaker)
curl -s -b /tmp/ck -o /dev/null -w '%{http_code}\n' $BASE/api/evictions
curl -s -b /tmp/ck -X POST -H 'Content-Type: application/json' \
  -d '{"tenantId":"x"}' -o /dev/null -w '%{http_code}\n' $BASE/api/evictions
curl -s -b /tmp/ck -X POST -H 'Content-Type: application/json' \
  -d '{"mode":"bulk","plotId":"x"}' -o /dev/null -w '%{http_code}\n' $BASE/api/water-reminders

# 15. A notice is issued with a computed vacate date and appears in the register
curl -s -b /tmp/cj -X POST -H 'Content-Type: application/json' \
  -d '{"tenantId":"<TENANT_ID>","breachCategory":"non_payment","noticeDays":30,"deliveryChannel":"copied","sendWhatsApp":false}' \
  "$BASE/api/evictions" | head -c 400
curl -s -b /tmp/cj "$BASE/api/evictions?status=sent" | head -c 300

# 16. Remedying a notice is one-way (second PATCH must be 409)
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"status":"remedied"}' "$BASE/api/evictions/<NOTICE_ID>"
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"resend":true}' -o /dev/null -w '%{http_code}\n' "$BASE/api/evictions/<NOTICE_ID>"

# 17. Water balance + reminder (24h window decides text vs template)
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"currentWaterBill":1200,"waterArrears":250,"billingMonth":"2026-01"}' \
  "$BASE/api/tenants/<TENANT_ID>/water-balance"
curl -s -b /tmp/cj "$BASE/api/whatsapp/window?tenantId=<TENANT_ID>"
curl -s -b /tmp/cj -X POST -H 'Content-Type: application/json' \
  -d '{"mode":"single","reminderType":"unsettled_arrears","tenantId":"<TENANT_ID>","deliveryChannel":"copied"}' \
  "$BASE/api/water-reminders" | head -c 400
curl -s -b /tmp/cj "$BASE/api/water-reminders?limit=5" | head -c 300

# 18. Water Paybill settings: admin only, audited, and reflected in reminders
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"waterPaybillBusinessNo":"888111","waterPaybillAccountNo":"CHINESE-PLOT"}' \
  "$BASE/api/properties/<PLOT_ID>" | head -c 300
curl -s -b /tmp/ck -X PATCH -H 'Content-Type: application/json' \
  -d '{"waterPaybillBusinessNo":"888111"}' -o /dev/null -w '%{http_code}\n' \
  "$BASE/api/plots/<PLOT_ID>"              # caretaker → 403
curl -s -b /tmp/cj "$BASE/api/audit-logs?action=plot_water_paybill_updated&limit=5"

# 19. Per-unit water account override, then a reminder that uses it
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"waterAccountNo":"ELD/998877"}' \
  "$BASE/api/tenants/<TENANT_ID>/water-balance" | head -c 300
curl -s -b /tmp/cj -X POST -H 'Content-Type: application/json' \
  -d '{"mode":"single","reminderType":"unsettled_arrears","tenantId":"<TENANT_ID>","deliveryChannel":"copied"}' \
  "$BASE/api/water-reminders" | grep -o 'Paybill Business No[^"]*' | head -2

# 20. Clearing the override falls back to the plot default
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"waterAccountNo":""}' "$BASE/api/tenants/<TENANT_ID>/water-balance" | head -c 300

# 21. Platform owner only: agency/trial dashboard
curl -s -b /tmp/cj "$BASE/api/super-admin/agencies" | head -c 400     # 200 for owner
curl -s -b /tmp/ck "$BASE/api/super-admin/agencies" -o /dev/null -w '%{http_code}\n'  # 403
curl -s -b /tmp/cj "$BASE/api/super-admin/invites" | head -c 300

# 22. Mint a 30-day trial invite and sign up through it
curl -s -b /tmp/cj -X POST -H 'Content-Type: application/json' \
  -d '{"invitedAgencyName":"Hodari Homes","invitedPhone":"0712000111"}' \
  "$BASE/api/super-admin/invites"        # copy invite.url + invite.whatsappMessage
curl -s "$BASE/api/onboarding/agency?invite_token=<INVITE_TOKEN>"     # public preview
curl -s -c /tmp/cn -H 'Content-Type: application/json' \
  -d '{"agencyName":"Hodari Homes","ownerName":"Hodari Owner","ownerPhone":"0712000111","ownerEmail":"owner@hodari.co.ke","password":"Trial-Pass-2026","inviteToken":"<INVITE_TOKEN>"}' \
  "$BASE/api/onboarding/agency"          # 201 + HTTP-only session cookie + trial end
curl -s -b /tmp/cn "$BASE/api/subscription"     # state trialing, ~30 days left
curl -s "$BASE/api/onboarding/agency?invite_token=<INVITE_TOKEN>"     # now "used" / 410

# 23. Agency email/password sign-in
curl -s -c /tmp/cn -H 'Content-Type: application/json' \
  -d '{"email":"owner@hodari.co.ke","password":"Trial-Pass-2026"}' \
  "$BASE/api/auth/agency-login" | head -c 300
curl -s -H 'Content-Type: application/json' \
  -d '{"email":"owner@hodari.co.ke","password":"wrong"}' \
  -o /dev/null -w '%{http_code}\n' "$BASE/api/auth/agency-login"   # 401

# 24. Trial lapse → writes 402, reads still open
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"action":"suspend"}' "$BASE/api/super-admin/agencies/<HODARI_ID>"
curl -s -b /tmp/cn "$BASE/api/subscription" -o /dev/null -w '%{http_code}\n'  # 403 suspended
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"action":"reactivate"}' "$BASE/api/super-admin/agencies/<HODARI_ID>"
curl -s -b /tmp/cj -X PATCH -H 'Content-Type: application/json' \
  -d '{"action":"activate_plan","planTier":"pro","months":3}' \
  "$BASE/api/super-admin/agencies/<HODARI_ID>" | head -c 300
curl -s -b /tmp/cn -X POST -H 'Content-Type: application/json' \
  -d '{"name":"Trial Plot"}' "$BASE/api/plots" -o /dev/null -w '%{http_code}\n'
# after a lapsed trial: 402 {"code":"TRIAL_EXPIRED"}; GET /api/workspace stays 200

# 25. Caretaker/landlord portal links: scoped, copyable, revocable
curl -s -b /tmp/cj "$BASE/api/admin/portal-links" | head -c 300      # plots list
curl -s -b /tmp/cj -X POST -H 'Content-Type: application/json' \
  -d '{"role":"caretaker","recipientName":"Mary Wanjiku","recipientPhone":"0722000111","plotId":"<PLOT_ID>"}' \
  "$BASE/api/admin/portal-links"        # returns link.url + whatsappMessage
curl -s "$BASE/api/portal/<LINK_TOKEN>" | head -c 400                 # no cookie needed
# caretaker payload has NO "financials" key on any plot; landlord payload does
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"tenantId":"<TENANT_ID>","billingMonth":"2026-12","amount":1350}' \
  "$BASE/api/portal/<LINK_TOKEN>/water-bills" | head -c 300
curl -s -X POST -H 'Content-Type: application/json' \
  -d '{"title":"Burst pipe in unit 4","priority":"high"}' \
  "$BASE/api/portal/<LINK_TOKEN>/maintenance" | head -c 300
curl -s -b /tmp/cj -X DELETE "$BASE/api/admin/portal-links/<LINK_ID>"
curl -s "$BASE/api/portal/<LINK_TOKEN>" -o /dev/null -w '%{http_code}\n'   # 410
# a plot id from another agency → 400 PLOT_SCOPE; a foreign tenantId → 403

# 26. Compliance identity on documents
curl -s -b /tmp/cj "$BASE/api/super-admin/agencies" | grep -o 'BN-P7SEBWY7' | head -2
psql "$DATABASE_URL" -c "SELECT business_reg_no, kra_pin, accounting_year_end FROM agencies WHERE is_platform_owner;"
```

### UI checks

1. `/login` → admin code → dashboard, header menu shows the portal links.
2. `/portal` → mint a code for each role; the copy buttons give a code and a
   `?code=` link.
3. Open a landlord link in a private window → landlord workspace with only that
   landlord's plots; no "Agency admin" tabs, no workspace switcher.
4. Same for caretaker (only their plots, no remittances/bank messages/letters) and
   tenant (only their tenancy, rent figures hidden).
5. Open a caretaker link while signed in as a landlord → gate with a role-mismatch
   message, not the caretaker data.
6. Revoke a code in `/portal` → the link stops working and any live session for that
   scope is signed out on the next request.

### Sprint 5 UI checks (SaaS, trials, token portals)

1. `/onboarding` → complete the form → lands on the dashboard with a trial banner
   showing the days left; `/super-admin` lists the new agency as `trial`.
2. `/super-admin` → *Generate 30-Day Trial Invite Link* → the link is copied and
   opens the onboarding form pre-filled with the invited agency name.
3. Same invite opened twice → second attempt says the invite was already used.
4. `/super-admin` table → `+14d` / `+30d` moves the badge; `Activate` with a tier
   and months switches the plan to active; `Suspend` → the agency sees the red
   suspended banner and all writes/LIST requests are refused.
5. Dashboard → *Caretaker & Landlord Links* → generate a caretaker link, open it
   in a private window (no cookie): roster, occupancy, water bill form and
   maintenance tickets only — no rent figures anywhere.
6. Generate a landlord link for the same plot: collections vs arrears, water
   arrears, active notices and a printable statement with the compliance footer.
7. Revoke a link → the URL returns "revoked" immediately; `access_count`
   incremented while it was live.
8. Print a receipt, a landlord statement and a notice to vacate → each carries
   "AMBUA NEST REALTY • Reg: BN-P7SEBWY7 • KRA PIN: A017460595Z • Floor 001, Room
   001, Langas Road, P.O. Box 30100-30100, Eldoret •
   eldorethousefinder.helpdesk@gmail.com • Tel: +254 722 712 935".
9. Mobile widths (360 px): token portals stack correctly, tables scroll inside
   their card, and the copy/WhatsApp/revoke buttons stay tappable.

