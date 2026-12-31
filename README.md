# Ambua Nest Realty — Rent Management System

Next.js 16 (App Router) + React + TypeScript + Drizzle ORM + PostgreSQL. Runs on Render
(`render.yaml`: web service `ambua-nest-realty`, database `ambua-nest-db`).

## Quick start

```bash
npm install
export DATABASE_URL="postgresql://user:pass@host:5432/db"
npm run dev            # http://localhost:3000
```

On the first request the app creates the schema if it is missing
(`src/db/bootstrap.ts`) — purely additive `CREATE TABLE IF NOT EXISTS` /
`ADD COLUMN IF NOT EXISTS` statements. No table is ever dropped or renamed.

Useful scripts:

| Command | What it does |
| --- | --- |
| `npm run dev` | Dev server |
| `npm run build` | Production build (must stay clean) |
| `npm start` | Serve the production build |
| `npm run typecheck` | `tsc --noEmit` (must stay clean) |
| `npm run lint` | ESLint |
| `npm run test:sms` | M-Pesa SMS parser and payer matching (no database needed) |
| `npm run test:house-alerts` | Opt-in house-match rules, delivery hooks, rate limits and service workers (no database needed) |

Client house-match alerts (consent, Web Push, WhatsApp/SMS hooks and worker setup) are documented in [docs/house-match-alerts.md](docs/house-match-alerts.md).

## Signing in

Authentication is **server-side sessions only** — no role, agency or owner name is
ever accepted from a request header or body. See `SECURITY.md` for the model.

| Who | Entry point | Credential |
| --- | --- | --- |
| Agency admin | `/login` | Admin **access code** (`ANR-XXXX-XXXX`) |
| Landlord | `/portal/landlord` | Landlord portal code |
| Caretaker | `/portal/caretaker` | Caretaker portal code |
| Tenant | `/portal/tenant` | Tenant portal code |
| Scout | `/scout` | Normalized call phone + scrypt-hashed password; first-time phone confirmation uses a one-time SMS + WhatsApp code |
| Other agency | `/portal/workspace` (admin session) | — |

Portal codes are created by an admin in **`/portal` → Access codes** (or with
`POST /api/auth/access-codes`). Each code is scoped to one role **and** one owner
(landlord name / caretaker name / tenant), shown once in plaintext, stored only as a
SHA-256 hash, and can be revoked at any time — revoking also kills every live session
for that scope.

Share links look like `https://<app>/portal/caretaker?code=ANR-XXXX-XXXX` and
auto-submit the code.

### Admin bootstrap

1. If `ADMIN_ACCESS_CODE` is set, that value is the admin code (it is re-hashed on boot,
   and every other admin code is revoked).
2. Otherwise, on first run the app generates a random admin code and logs it **once**:

   ```
   [Ambua Nest Bootstrap] Admin access code: ANR-XXXX-XXXX
   ```

   Copy it from the Render logs, sign in, then mint a fresh code and revoke the
   bootstrap one.

## Environment variables

| Variable | Required | Purpose |
| --- | --- | --- |
| `DATABASE_URL` | yes | PostgreSQL connection string |
| `ADMIN_ACCESS_CODE` | recommended | Pins the admin access code (rotate by changing it) |
| `WHATSAPP_CONFIG_KEY` | for per-agency WhatsApp | Encryption key for the credentials agencies store in **Settings → WhatsApp** (AES-256-GCM). Falls back to `SESSION_SECRET` → `AUTH_SECRET` → `ADMIN_ACCESS_CODE`. |
| `WHATSAPP_VERIFY_TOKEN` | for webhook | Meta `hub.verify_token`. **In production the webhook refuses to verify when this is unset (503).** Also accepted: `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `META_WHATSAPP_VERIFY_TOKEN`, `WHATSAPP_HUB_VERIFY_TOKEN`. The value is normalised (trimmed, wrapping quotes and invisible whitespace stripped) on both sides, and every attempt logs one `[WA Verify Debug]` line with a token length + truncated SHA-256 instead of the token — see [docs/whatsapp-verify.md](docs/whatsapp-verify.md). An agency that stores its own verify token uses that one instead. |
| `WHATSAPP_APP_SECRET` | recommended | Enables `X-Hub-Signature-256` HMAC verification of inbound WhatsApp payloads. An agency that stores its own app secret uses that one instead. |
| `WHATSAPP_CLOUD_ACCESS_TOKEN` / `WHATSAPP_TOKEN` | platform owner only | Cloud API bearer token for **the platform owner's own workspace**. External agencies must connect their own number — there is no fallback. |
| `WHATSAPP_PHONE_NUMBER_ID` | platform owner only | Sender phone number id that belongs to the platform owner's workspace. |
| `WHATSAPP_API_VERSION` | optional | Graph API version, default `v21.0`. |
| `WHATSAPP_TEMPLATE_BREACH_NOTICE` | optional | Utility template name for eviction notices, default `tenancy_breach_notice`. |
| `WHATSAPP_TEMPLATE_TENANT_PORTAL` | for automatic tenant links | Approved utility template for the tenant welcome link, default `tenant_portal_welcome` (language `en`). Five body variables in this order: tenant name, plot, unit, monthly rent, portal link. Without it, links reach only tenants who wrote to you in the last 24 hours. |
| `SCOUT_SMS_GATEWAY_URL` / `SCOUT_SMS_GATEWAY_TOKEN` | for Scout SMS | Outbound SMS webhook for one-time Scout registration/recovery codes. `SMS_GATEWAY_URL` and the billing SMS webhook are accepted as fallbacks. The destination host must pass the outbound URL allowlist (`MPESA_ALLOWED_OUTBOUND_HOSTS` can add it). Without a gateway, SMS delivery is recorded as failed; no code or auth bypass is exposed. |
| `SKIP_SCOUT_LOGIN_OTP` | **TEMPORARY** support bypass | **TEMPORARY — remove once live Scout SMS OTP delivery is verified.** When `true`, a scout with valid credentials may sign in without phone confirmation, and a scout holding a **`trustedBypass`** grant may complete a password reset with an admin-issued one-time link instead of the 6-digit SMS/WhatsApp OTP (the admin response also returns a copyable "Copy Reset Link"). It never overrides suspension, invalid credentials, rate limits or anti-scam blocks. When the flag is retired, revoke every trusted-bypass grant and delete the env var. |
| `WHATSAPP_TEMPLATE_SCOUT_VERIFICATION` | recommended for new numbers | Approved Meta **Authentication** template (language `en`, e.g. `scout_login_otp`). Sent with the code as the body `{{1}}` parameter and as the copy-code button parameter (`button` / `url` / index 0). Recipient is `wa_id` in E.164 without `+` (`0718654762` → `254718654762`). Without it, Scout falls back to the platform Cloud API text sender, which only delivers inside the 24-hour window. Each channel's result is audited in `registration_verifications` and returned as `delivery.smsSent` / `delivery.whatsappSent`. |
| `WHATSAPP_SCOUT_OTP_COPY_CODE_BUTTON` | optional | Default on. Set `false` only if the approved template has no copy-code button, since Meta rejects a button component the template lacks. |

**Scout OTP rate-limit keys** (documented in `src/lib/marketplace/scout-auth.ts`): `scout-register` (IP), `scout-verify-request` (IP), `scout-verify` (IP, failed attempts), `scout-verify-resend` (`ip:phone`), `scout-verification-<purpose>` (agent id), `scout-admin-reset-<purpose>` (agent id).

**Graph failures:** a rejected send logs the HTTP status, `error.code`, `error.error_subcode`, `error.message` and `fbtrace_id` (Meta's support trace id), and that same detail is stored in the channel's error field.
| `WHATSAPP_TEMPLATE_RENT_DUE` | optional | Utility template sent before the due date, default `rent_due_reminder` (language `en`). |
| `WHATSAPP_TEMPLATE_RENT_ARREARS` | optional | Utility template sent after the due date, default `rent_arrears_notice` (language `en`). |
| `CRON_SECRET` | recommended on Render | Lets an external scheduler run the rent reminders (`POST /api/cron/rent-ladder`) and the agency billing lifecycle (`POST /api/cron/platform-billing`) with `Authorization: Bearer <CRON_SECRET>`. Without it these endpoints answer 503. |
| `WHATSAPP_TEMPLATE_WATER_REMINDER` | optional | Utility template name for water reminders, default `water_bill_reminder`. |
| `WHATSAPP_TEMPLATE_UTILITY_BILL` | optional | Utility template used when dispatching itemized water/power bill messages outside the 24-hour window, default `water_bill_reminder` (same five variables: tenant, unit+property, period, total due, due date). |
| `MPESA_CALLBACK_TOKEN` | recommended | Shared secret for the Daraja callback (`?token=` or `x-ambua-callback-token`). Unset = callbacks accepted unsigned (Safaricom does not sign C2B). |
| `MPESA_CONSUMER_KEY` / `MPESA_CONSUMER_SECRET` | for STK Push | Daraja app credentials. **Server-side only** — never exposed to the browser. Unset = every STK attempt returns `MANUAL_FALLBACK` and the office sends the copy-ready WhatsApp prompt instead. |
| `MPESA_STK_PASSKEY` | for STK Push | Lipa Na M-Pesa Online passkey. |
| `MPESA_STK_SHORTCODE` / `MPESA_STK_SHORTCODE_TYPE` | for STK Push | The Till/Paybill that collects the prompt (`CustomerPayBillOnline` / `CustomerBuyGoodsOnline`). Defaults to `MPESA_SHORTCODE` / `MPESA_PAYBILL` when unset. |
| `MPESA_STK_CALLBACK_URL` | for STK Push | Public HTTPS URL of the STK callback, e.g. `https://rent.example.co.ke/api/mpesa/stk-callback`. Append `?token=…` to use `MPESA_CALLBACK_TOKEN`. |
| `MPESA_PLATFORM_TILL` / `MPESA_PLATFORM_TILL_OWNER` | optional | Platform-billing Till for agency subscription payments. Defaults to `9597373` / `Beavon Atambo`. See `docs/platform-billing.md`. |
| `MPESA_PLATFORM_STK_CALLBACK_URL` / `MPESA_PLATFORM_C2B_VALIDATION_URL` / `MPESA_PLATFORM_C2B_CONFIRMATION_URL` | optional | Overrides for the platform-billing webhook URLs (default derived from `NEXT_PUBLIC_APP_URL` + `MPESA_CALLBACK_TOKEN`). Register the C2B pair on Till 9597373 in the Daraja portal. |
| `MPESA_CALLBACK_ALLOWED_IPS` | optional | Exact-IP/CIDR allowlist for Daraja webhooks (tenant + platform billing). Off by default — Safaricom egress ranges rotate; keep `MPESA_CALLBACK_TOKEN` set regardless. Conflicting `x-forwarded-for` / `x-real-ip` headers are rejected as spoofed when an allowlist is set. |
| `MPESA_REQUIRE_HTTPS` / `MPESA_CALLBACK_TRUST_PROXY` | optional | HTTPS is required for platform-billing webhooks in production (`true`/`false` overrides); set `MPESA_CALLBACK_TRUST_PROXY=false` to prefer `x-real-ip` only. Rejected payloads are still logged to `mpesa_callbacks` with `rejected` / `verification_status`. |
| `BILLING_DUE_DAY` / `BILLING_GRACE_DAYS` | optional | Day of month (default `5`) and grace days after due (default `7`) for recurring monthly agency invoices. |
| `BILLING_REMINDER_CHANNELS` | optional | Comma list of reminder hooks, default `sms,whatsapp,email`. WhatsApp uses the existing Cloud API dispatcher. |
| `BILLING_REMINDER_SMS_URL` / `BILLING_REMINDER_SMS_TOKEN` | optional | Outbound SMS webhook for billing reminders; unset = hand-off `sms:` link logged per invoice/stage/channel. |
| `BILLING_REMINDER_EMAIL_URL` / `BILLING_REMINDER_EMAIL_TOKEN` | optional | Outbound email webhook for billing reminders; unset = `mailto:` hand-off logged per invoice/stage/channel. |
| `R2_ACCOUNT_ID` / `R2_ACCESS_KEY_ID` / `R2_SECRET_ACCESS_KEY` / `R2_BUCKET_NAME` / `R2_PUBLIC_URL` | for the video marketplace | Cloudflare R2 bucket for listing walkthrough videos and photos. Agents upload browser → R2 through presigned PUT URLs (`POST /api/marketplace/uploads/presign`; MP4/WebM/MOV ≤ 200 MB, JPG/WebP ≤ 8 MB) and tenants stream from `R2_PUBLIC_URL` (zero egress). Unset = uploads answer 503 and agents may paste a direct https video link instead. |
| `TIKTOK_EXTRACTOR_API_URL` | optional | JSON extractor used by the TikTok import endpoints (`POST /api/scout/import-tiktok`, `POST /api/marketplace/import-tiktok`). Default `https://www.tikwm.com/api/` (called as `?url=<tiktok link>`); set a self-hosted extractor or a template containing `{url}` to use your own. https only. The importer downloads the clean MP4 (`Content-Type: video/mp4`, ≤ 200 MB), stores it in the R2 bucket beside the cover and returns the native `videoUrl` so the website player streams it — no TikTok iframe. |
| `PUBLIC_SITE_URL` | optional | Public marketing site that hosts `/houses` (default `https://www.ambuanestrealty.co.ke`); used in WhatsApp auto-matcher links. |
| `PUBLIC_API_EXTRA_ORIGINS` | optional | Comma list of extra origins allowed to call `/api/public/*` from a browser (default: www + portal.ambuanestrealty.co.ke). |
| `DARAJA_BASE_URL` / `MPESA_ENVIRONMENT` | optional | Defaults to `https://api.safaricom.co.ke`; `sandbox` switches to `https://sandbox.safaricom.co.ke`. |
| `GEMINI_API_KEY` / `GEMINI_MODEL` | for AI desk | Server-side Google Gemini key and optional model (default `gemini-2.5-flash`). Both web chat and WhatsApp use `@google/genai` Function Calling; financial figures are returned only by role/workspace-scoped tools. |
| `WHATSAPP_TEMPLATE_ASSISTANT_OTP` | recommended for public financial queries | Approved Meta Authentication template (language `en`) with the 4-digit code as body `{{1}}` and copy-code button. Public website users must complete this WhatsApp OTP before tenant, landlord or agency records are released. Without a template, delivery falls back to free-form text inside Meta's 24-hour window and the local delivery preview is immediately redacted. |
| `WHATSAPP_ASSISTANT_OTP_COPY_CODE_BUTTON` | optional | Default on. Set `false` only when the assistant OTP template has no copy-code button. |
| `DATABASE_SSL_CA` | optional | PEM CA bundle; enables certificate verification |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | optional | `true` / `false`, overrides the TLS policy |
| `DATABASE_SSL` | optional | `false` disables TLS entirely (local only) |
| `NEXT_PUBLIC_APP_URL` | recommended | Canonical public URL (e.g. `https://rent.ambuanest.co.ke`). Used to build **absolute** invite links (`/onboarding/<token>`) and caretaker/landlord portal links (`/portal/…/<token>`) that are copied or sent over WhatsApp. Falls back to the request's `x-forwarded-host`/`host`. |
| `AGENCY_SESSION_SECRET` | not used | Reserved: agency sessions reuse the existing HTTP-only `ambua_session` cookie (opaque server-side token, 12 h admin TTL). No new secret is required. |

## Portals

Each role has a standalone route that renders only its own data (server-side scoped
payload, then the existing `LandlordPortalView` / `CaretakerPortalView` /
`TenantPortalView`):

```
/login              admin sign-in
/                   admin dashboard (portals are redirected to their own route)
/portal             admin hub: access codes, portal links, workspace switcher
/portal/workspace   switch between agencies (admin)
/portal/landlord    landlord workspace
/portal/caretaker   caretaker workspace
/portal/tenant      tenant workspace
/sign/...           public signing links (unchanged, token-based)

/onboarding                 self-service 30-day free trial signup
/onboarding/<invite_token>  invite-only signup (single use, 14-day link life)
/agency-login               agency owner email + password sign-in
/super-admin                platform owner: partner agencies, plans, trials
/portal/caretaker/<token>   tokenized caretaker link (no session needed)
/portal/landlord/<token>    tokenized landlord link (no session needed)
```

## Tenant self-service portal (`/app/[tenantToken]`)

One personal link (portal token **or** tenant access code) opens a landing
header with the web portal, an **Android APK download**
(`NEXT_PUBLIC_ANDROID_APK_URL`, falling back to `/download`) and a **PWA
install prompt**. The Agency Console has **App Link** per tenant
(`POST /api/tenants/[id]/app-link`) and **Send Links to All Unnotified Active
Tenants** (`POST /api/tenants/portal-links-send`), which skips everyone who
already received a link.

The tokenized tenant portal (`TenantTokenPortal`) is fully self-service and
derives tenant/plot/agency **only** from the validated token (32-byte
`crypto.randomBytes` base64url, SHA-256 hashed at rest; body/query ids are
ignored, out-of-scope → 403/404):

- **Balances & receipts** — rent due, arrears, water balance, itemized payment
  history (rent/water/power split), a *Paste M-Pesa Confirmation SMS* box that
  queues into **Pending Verification** with agency-wide transaction-code +
  message-hash deduplication (`POST /api/portal/[token]/mpesa-paste`), and a
  one-click download of **Stage-3 (final-approved, landlord-signed/stamped)**
  receipts via the token-scoped
  `GET /api/portal/[token]/receipts/[paymentId]?download=1` (tenant's own
  payments only; non-final → 403).
- **Notice to Vacate** — vacate date + reason + M-Pesa refund number;
  server-side notice-period enforcement from the signed agreement, an
  auto-generated `ANR/NTV/YYYY-NNN` reference, an agency WhatsApp alert, a
  landlord-portal *Active notices to vacate* entry, and a **Deposit Refund
  Checklist** (Keys Returned / Inspection / Final Water / Refund Status)
  (`POST /api/portal/[token]/vacate`, `src/lib/vacate-notice.ts`).
- **Maintenance with broken-item photos** — quick tags (Door/Lock, Plumbing,
  Electrical, Leak, Window, Other), urgency, description and/or up to 3 photos
  (camera `capture` or gallery). Clients compress to a 1280px edge / ~500 KB
  target via canvas re-encode (EXIF GPS stripped); the server enforces count,
  size and image-header (magic-byte) checks plus token ownership
  (`src/lib/compress-image.ts`, `validatePhotos`). Photos are **not** embedded
  in payloads — they are served by the scoped
  `GET /api/portal/[token]/maintenance-photos/[ticketId]/[photoId]` endpoint
  and shown as clickable thumbnails/lightbox in the tenant portal, Landlord
  Portal and Agency Console; WhatsApp alerts include the photo count.
- **Lease summary** — tenancy start, deposit on file, monthly rent, plot
  **house rules** and **announcements** (edited per plot in the plot editor,
  `plots.house_rules` / `plots.announcements`), and a caretaker call/WhatsApp
  contact button.

**Landlord bulk HFCB/bank SMS import** (token portal): *Paste Bulk Bank /
M-Pesa SMS* splits pasted multi-SMS blocks, deduplicates existing transaction
codes, matches tenants across all of the landlord's plots, and classifies rows
as **Matched Tenant** (checked, auto-assigned), **Needs Unit Selection**
(dropdown) or **Ignore — Shop / Non-Rent** (unchecked). *Import Selected Rent
Payments* records only checked rows as landlord-verified ledger payments
(`POST /api/portal/[token]/bulk-import`).

**Automatic WhatsApp landlord summaries:** an inbound WhatsApp message from a
number matching `plots.landlord_phone` (any Kenyan format) bypasses the
generic fallback and receives the live portfolio digest — occupancy, collected
vs due, arrears, water due, pending approvals, plot-by-plot breakdown and the
private `/portal/landlord/[token]` link (`src/lib/landlord-portfolio.ts`,
webhook handler).

## Multi-tenant SaaS (agencies, trials, portal links)

```
POST   /api/onboarding/agency            open or invited signup → 30-day trial
GET    /api/onboarding/agency?invite_token=…  invite preview (public)
POST   /api/auth/agency-login            email + password → admin session
GET    /api/subscription                 state/plan/trial days for the banner
GET    /api/super-admin/agencies         platform owner: all agencies + usage
PATCH  /api/super-admin/agencies/<id>    extend_trial | activate_plan | suspend | reactivate
GET    /api/super-admin/invites          invite links + status
POST   /api/super-admin/invites          mint a 30-day invite (returns url + WhatsApp text)
GET    /api/admin/portal-links           agency links + plot list
POST   /api/admin/portal-links           create caretaker/landlord link
PATCH  /api/admin/portal-links/<id>      rename / re-activate
DELETE /api/admin/portal-links/<id>      revoke
GET    /api/portal/<token>               portal payload (roster / finances / tickets)
POST   /api/portal/<token>/water-bills   caretaker captures a monthly water bill
POST   /api/portal/<token>/maintenance   caretaker/landlord raises a ticket
```

**Trial enforcement.** A workspace on an expired trial keeps full read/export
access; every mutating request returns `402` with
`{ "code": "TRIAL_EXPIRED", "message": "Your 30-day free trial has ended. Contact
Ambua Nest Realty (+254 722 712 935) to activate your plan." }`. A suspended
workspace is blocked for reads and writes (`403 SUBSCRIPTION_SUSPENDED`). The
platform owner row (`agencies.is_platform_owner = TRUE`) is always exempt.

**Plans.** `trial` (30 days) → `starter` (100 units) → `pro` (500 units) →
`unlimited`. Activation sets `subscription_ends_at`; the +14/+30-day trial
extensions move `trial_ends_at` forward from the later of now and the current
end date.

**Portal links.** Long random tokens (SHA-256 hashed at rest, plaintext kept for
the "Copy" button), pinned to one plot (caretaker) or several (landlord).
Caretaker links never receive rent, collection or statement data — the server
strips it, not the UI. Revoking sets `is_active = FALSE` and the token returns
`410 Gone`.

## White-label branding & the platform credit

Every subscribing agency renders **only its own identity**. Agency Settings
(`PATCH /api/agency`) accepts `name`, `displayName` (trading name), `logoUrl`,
`businessRegNo`, `kraPin`, `email`, `address`, `phone`, `paybillNumber`,
`accountPrefix`, `accountingYearEnd` plus the stamp/signature artwork, and those
values are the only ones printed on receipts, statements, notices, agreements,
tick sheets and portals. Ambua Nest Realty's own statutory identity
(`BN-P7SEBWY7`, `A017460595Z`, the Eldoret address, the platform phone/email and
Paybill `522533`) lives **only** on its own `agencies` row —
`src/components/ComplianceFooter.tsx` exports it as `PLATFORM_COMPLIANCE` for the
platform's own surfaces (landing page, signup, agency login, super-admin) and it
is never used as a render-time fallback for a partner agency.

**The locked credit.** `PLATFORM_CREDIT.label` (`Powered by Ambua Nest Realty`,
no phone, no email) is non-editable and appears:

| Surface | Where |
| --- | --- |
| 80 mm thermal receipt | last line of the slip (`ReceiptModal`, `/print/receipt/[id]`) |
| A4 receipt / statement / notice / agreement / tick sheet / management letter | bottom footer margin below the agency's own compliance block (`ComplianceFooter`, `.powered-by`) |
| Caretaker / landlord / tenant / workspace portals | `PortalShell` footer (`PoweredByCredit`) |
| Admin sidebar | `AmbuaDashboard` footer (`PoweredByCredit tone="dark"`) |
| Receipt verification page, signed-copy pages | below the agency's own line |

`agencies.show_powered_by` is kept for backwards compatibility but is forced to
`TRUE` on every write — the credit is not plan-gated and cannot be switched off.
`BrandLogo` falls back to a monogram built from the agency's own name, never to
`/images/ambua-logo.png`.

**Privacy wall.** `/super-admin` and `/api/super-admin/*` return subscription and
billing metadata only — `agency_name`, contact email/phone, `plan`,
`trial_ends_at`, `subscription_status`, `created_at`. The query touches the
`agencies` table alone: no plots, units, tenants, payments, M-Pesa pastes or
portal links. Cross-workspace switching (`POST /api/auth/workspace`) is a
platform-owner capability; a partner agency receives `403 WORKSPACE_SCOPE` for
any other agency id and its workspace switcher lists only its own workspace
(`getWorkspacePayload` filters `agenciesList`).

## Public landing page, self-serve trial & SEO

The marketing surface is separate from the console: `/` is a static,
server-rendered landing page and `/signup` is the self-serve trial form. The
agency console now lives at **`/dashboard`** (a session is required; anonymous
visitors are redirected to `/login?next=/dashboard`).

```
GET  /                 public landing page (pricing, features, FAQ, JSON-LD)
GET  /signup           self-serve 30-day trial form
GET  /robots.txt       allow `/` + `/signup`, disallow everything private
GET  /sitemap.xml      the two indexable URLs
GET  /opengraph-image  generated 1200x630 OpenGraph card
GET  /dashboard        the agency console (formerly `/`)
```

**Signup.** `/signup` posts to the existing `POST /api/onboarding/agency`
provisioner with `requireEmail: true`, so an email is mandatory on the public
form. The handler rate-limits by IP (5 signups/hour), reserves a unique slug,
inserts the agency with `plan_tier = 'trial'`, `subscription_status = 'trialing'`
and `trial_ends_at = now + 30 days`, writes the audit trail, sets the session
cookie and returns `redirectTo: "/dashboard"`. The new agency sees an empty
workspace of its own: no Ambua Nest Realty plots, tenants or `/super-admin`.

**Trial countdown.** `TrialHeaderPill` (in `src/components/TrialStatusBanner.tsx`)
reads `/api/subscription` and renders the remaining days in the workspace header
for `trialing` agencies, and a red "Trial ended · read-only" pill once it lapses.
`TrialStatusBanner` still shows the full renewal card in the last fortnight.

**Read-only expiry.** Every mutating route calls
`requireWriteAccess(actor)` (`src/lib/tenant-guard.ts`) after its role check.
A lapsed trial keeps reads, printing and CSV/JSON export working, while writes
return `402 { code: "TRIAL_EXPIRED" }`. Webhooks and tokenized portal links stay
unguarded on purpose: an inbound M-Pesa confirmation must never be lost because
a workspace lapsed.

**Indexing rules.** Indexable routes are `/` and `/signup` only — everything else
gets `X-Robots-Tag: noindex, nofollow` from `src/middleware.ts`, is disallowed in
`src/app/robots.ts`, and inherits `robots: { index: false }` from the root layout
(the two public pages opt back in). Private surfaces include `/dashboard`,
`/admin`, `/super-admin`, `/portal/*`, `/api/*`, `/print`, `/verify`,
`/agreement`, `/sign`, `/onboarding`, `/login` and `/agency-login`.

**Metadata.** `src/app/layout.tsx` sets `metadataBase` from
`NEXT_PUBLIC_APP_URL` (fallback `https://ambua-nest-rent-system.onrender.com`),
plus the title template, OpenGraph and Twitter defaults. The landing page adds a
canonical URL and `SoftwareApplication` JSON-LD (publisher `Organization`,
business registration `BN-P7SEBWY7`, KRA PIN `A017460595Z`, and one `Offer` per
plan).

## M-Pesa reconciliation

Every confirmation — Daraja callback or pasted SMS — is recorded once in
`mpesa_ingestion_events`:

* `mpesa_receipt_number` **and** a deterministic `fallback_hash` are unique per
  workspace, so retried callbacks and re-pasted SMS are rejected as duplicates
  instead of crediting a unit twice.
* A confirmation is auto-posted only when the account/unit reference resolves to
  exactly one active tenancy **and** the sender phone matches the tenant's number
  on file.
* Unmatched, ambiguous, phone-less, mismatched or vacated-tenancy confirmations
  go to the **Needs Review** queue (`/api/mpesa/review`, dashboard tab
  *M-Pesa Reconciliation*) where an admin assigns or dismisses them.
* Caretaker pastes keep going to `pending_approval` and are only written to the
  ledger when an admin approves them.

Endpoints:

| Method | Path | Purpose |
| --- | --- | --- |
| POST | `/api/mpesa/webhook` | Daraja STK/C2B callback (idempotent, 200 on duplicate) |
| GET | `/api/mpesa/review` | Needs Review queue + counts (admin) |
| POST | `/api/mpesa/review/[id]` | `{action:"assign", tenantId}` or `{action:"dismiss"}` (admin) |
| GET | `/api/audit-logs` | Audit trail, `format=csv` for export (admin) |
| GET | `/api/export/[tenants\|payments\|mpesa-ingestion\|statement]` | Scoped CSV exports |

## Eviction / notice to vacate

`eviction_notices` is the legal register. Notices are created as
`ANR/NTV/<year>-###` (unique per workspace), the vacate date is computed as
`issue_date + notice_days` and stored — never recomputed — because a served
notice is evidence. Ten breach reasons ship with formal Kenyan tenancy wording,
a 30-day residential period is enforced as a **warning**, not a block, and the
document never threatens water/power disconnection or a lockout: possession is
only ever described as being recovered in accordance with the law.

| Method | Route | Notes |
| --- | --- | --- |
| GET | `/api/evictions` | Register, scoped (tenants only see their own) |
| POST | `/api/evictions` | `{tenantId, breachCategory, noticeDays, deliveryChannel, sendWhatsApp}` — admin/landlord only |
| PATCH | `/api/evictions/[id]` | `{status:"remedied"\|"vacated"\|"escalated"}` or `{resend:true}` |

## Water bills & arrears

Multi-unit plots (BENOM CHINESE, Benom Kokwas, Benom Langas/Kisumu Ndogo) meter
each tenant separately, so `tenants` carries `current_water_bill`,
`water_arrears` and `water_billing_month`. Total water due is always the sum of
both, and every reminder states them separately so a tenant can never claim the
figures were ambiguous.

| Method | Route | Notes |
| --- | --- | --- |
| POST | `/api/water-reminders` | `{mode:"single"\|"bulk", reminderType:"new_bill"\|"unsettled_arrears", tenantId?/plotId?/propertyName?, deliveryChannel}` |
| GET | `/api/water-reminders` | Reminder history for the actor's scope |
| PATCH | `/api/tenants/[id]/water-balance` | Enter the month's bill and carried-forward arrears (admin/caretaker) |
| GET | `/api/whatsapp/window?tenantId=` | Which channel the next message will use |

### Water Paybill routing

Water is usually billed by the water company, not the landlord, so each property
carries its own Paybill instead of inheriting the rent Paybill:

| Column | Meaning |
| --- | --- |
| `plots.water_paybill_business_no` | Paybill business number tenants pay water into (e.g. ELDOWAS) |
| `plots.water_paybill_account_no` | Default water account for the property |
| `tenants.water_account_no` | Optional per-unit override (own meter / own account) |

Resolution (`src/lib/water-billing.ts → resolveWaterPaybill`):

| Value | Order |
| --- | --- |
| Business number | plot → agency `paybill_number` → `—` |
| Account number | tenant override → plot default → unit number |

So a reminder is never sent without an account, and a tenant with its own meter
always pays into that account. Both numbers are editable from the UI (property
card → *Water Paybill*, the *Water Bills & Arrears* header, or the tenant drawer
via *Edit Account / Paybill*), and sending a reminder persists any pending edit
first so the register always matches what the tenant was told.

| Method | Route | Notes |
| --- | --- | --- |
| PATCH | `/api/plots/[id]` | Real handler — accepts `waterPaybillBusinessNo`, `waterPaybillAccountNo` (admin) |
| PATCH | `/api/properties/[id]` | Alias for the same handler, for property-centric clients |

`WHATSAPP_TEMPLATE_WATER_REMINDER_PAYBILL_VARS=true` appends `{{6}}` (business
number) and `{{7}}` (account number) to the template payload — only set it once
the approved template actually declares those variables.

## WhatsApp 24-hour window

Meta accepts free-form text only for 24 hours after the tenant's last inbound
message. `src/lib/whatsapp-delivery.ts` decides the channel from
`whatsapp_messages` before every send:

* inside the window → free-form text;
* outside it → the approved Utility template
  (`tenancy_breach_notice` / `water_bill_reminder`, language `en`);
* a text attempt rejected with Meta error **131047** → automatically retried once
  as the template.

The UI preview shows which path will be taken, using the same pure function the
sender uses, so what the agent reads is what the tenant receives.

## WhatsApp delivery log

`whatsapp_messages` records every receipt, reminder, notice and AI reply with its
`wa_message_id`, then advances `queued → sent → delivered → read` (or `failed`)
from Meta's status callbacks. Inbound messages are deduplicated on
`wa_message_id` before the AI runs, so a webhook retry never sends a second
reply.

## Per-agency WhatsApp (each agency brings its own number)

Every agency connects **its own** WhatsApp Business number in
**Settings → WhatsApp** (`/settings/whatsapp`). Nothing is shared:

| Concern | Where it lives | Isolation rule |
| --- | --- | --- |
| Credentials | `whatsapp_connections` | Access token, app secret and verify token are encrypted with AES-256-GCM (`WHATSAPP_CONFIG_KEY`). One row per agency. |
| Inbound routing | `whatsapp_connections.phone_number_id` / `waba_id` | An event is attributed only to the agency that owns that number — there is **no** "first agency" fallback. Unknown numbers are acknowledged and dropped. |
| Callback URL | `webhook_routing_key` | `https://<host>/api/whatsapp/webhook/<key>`; the key is unguessable and can be rotated (the old URL dies). The event's `phone_number_id` must match the connection behind the key. |
| Auto-reply | `whatsapp_automation` | Business days/hours + timezone, after-hours text, fallback text, opt-out keywords. Keyed by `agency_id`. |
| Opt-out | `whatsapp_opt_outs` | `STOP` / `UNSUBSCRIBE` (configurable) sets `opt_out`; every send to that number on that agency is `suppressed` — except the one-line confirmation. |
| Outbound queue | `whatsapp_outbound_queue` | `queued → sending → sent / failed / suppressed / cancelled`, with `kind` (`receipt`/`reminder`/`notice`/`chat`), `template_status` and `credential_source`. |
| Templates | `whatsapp_templates` | Mirrored from the agency's own WABA with its approval status. |

Rules that hold everywhere:

* **No credential fallback.** `resolveWhatsAppConfig(agencyId)` returns the
  agency's own WABA, or — for the platform owner's workspace only — the
  deployment env token, or nothing. An external agency with no connection sends
  nothing: the message is queued with a `wa.me` link the staff can send by hand.
* **Owner-only edits.** `staffCan(actor, "manage_whatsapp")` is granted to
  `agency_owner` only. `office_manager` can read the page, `field_agent` cannot
  reach it at all. Credentials are never rendered back to the browser — only
  "stored / not stored" flags.
* **Never in `/super-admin`.** The platform console reads the workspace payload,
  which does not include any WhatsApp connection column.


## M-Pesa STK Push & multi-rail payments

Everything in this section is **`agency_id`-scoped**: a rail read, an STK
request, an intake paste and a payout batch can only ever see the agency that is
signed in.

### Modes of payment vs modes of receiving

Two different questions, deliberately kept apart on every ledger row:

| | Values | Question it answers |
| --- | --- | --- |
| `payment_mode` | `mpesa_send_money`, `mpesa_paybill`, `mpesa_till`, `bank_transfer`, `cash`, `mpesa_stk_push` | **How** did the money arrive? |
| `receiving_mode` | `paybill`, `till`, `bank`, `cash` | **Where** did the agency (or landlord) receive it? |

The agency owner configures both in **Settings → Payments & Rails**, together
with the actual account details: Paybill business number + account-reference
rule (e.g. `HFCB`, so unit 04 pays `HFCB-04`), Till number, bank name/code +
account, or cash desk. Agencies created before this feature keep working: when no
rail rows exist the summary is derived from the legacy `paybillNumber` /
`accountPrefix` / `defaultPaybillBusinessNo` / `tillNumber` / bank columns.

Only the **agency owner (CEO)** can change where tenants send money
(`staffCan(actor, "edit_paybill")`); office staff can read the rails, field
agents cannot even open the page. `GET /api/payment-rails` returns the summary,
`POST` accepts `action: save_rail | set_modes | set_default` and never returns a
secret.

### STK Push (rent, power, water, penalties)

`POST /api/mpesa/stk-push` with `{ tenantId, chargeType, amount, phone?, destination?, notes? }`.
`chargeType` is `rent | water | power | penalty | mixed | other` and
`destination` picks the rail: `paybill` / `till` (agency rails, e.g. the penalty
Till) or `landlord_number` (a landlord who receives directly).

* Daraja is called server-side only; credentials never reach the client.
* `checkout_request_id`, `merchant_request_id`, amount, phone and status
  (`pending | paid | cancelled | timeout | failed`) are persisted in
  `stk_push_requests`.
* `POST /api/mpesa/stk-push/:id/query` re-checks Daraja when the callback never
  arrives (the *STK query* fallback).
* `POST /api/mpesa/stk-callback` is idempotent: the first `ResultCode: 0` body
  creates the ledger payment keyed on `MpesaReceiptNumber`; replays return
  `duplicate: true` and never double-post. Non-zero result codes mark the
  request `cancelled` / `timeout` / `failed`.
* **Manual / WhatsApp fallback only:** when Daraja is not configured, or the
  destination rail cannot be prompted (a bank account, a cash desk, a landlord
  number with no STK shortcode), the endpoint answers `409 MANUAL_FALLBACK`
  with `fallbackMode: "manual_whatsapp"` and stores the request as `failed`, so
  the office sends the copy-ready prompt instead of pretending a prompt went
  out.

### Collection mode, commission and landlord payouts

Each plot is `agency_collected_remit` (default) or `direct_to_landlord`.
Commission is charged on **rent only** — water, power and penalties are
pass-through and never inflate commission:

```
gross_collected = rent + water + power + penalty collected this period
commission      = rent_collected × commission_rate%
net_landlord_payable = gross_collected − commission − approved_expenses
```

The rate and the payout day (default the 15th of the following month) are set per
plot. Deposits are shown as money held in trust and never enter the payout.
**Landlord Payouts** has the A4 PDF and the WhatsApp summary; landlords see the
same statement read-only in their portal. Expenses reported by caretakers count
only after approval, and an approved month keeps its figures.

`GET/POST /api/payouts` builds one batch per `(agency, plot, period)`
(`build` / `build_all`), then `approve` → `mark_paid` with a required
**reference number** (M-Pesa code, bank ref or cheque no). Approval and
settlement need `approve_records` (CEO/office) — never a field agent. Approved
batches are mirrored into `landlord_remittances` so the existing remittance
views and statements stay correct. `PUT /api/payouts` returns the commission
settlement for a `direct_to_landlord` plot (what the landlord owes the agency
after collecting rent themselves).

### Power & water utility billing

`src/lib/utility-billing.ts` keeps the utility side in its own bucket: a tenant
carries `current_power_bill` + `power_arrears` (+ meter number and optional
token note), water keeps its existing columns, and a single payment can be split
by `charge_type` (`rent_amount`, `water_amount`, `power_amount`, …). The split
must add up to the payment amount (`400 SPLIT_MISMATCH`), which is what stops a
"rent" payment from silently absorbing a power bill. `receiptBreakdown()`
renders the per-charge lines used by receipts and prompts, and the
`billed_to_agency` / `billed_to_landlord` responsibility flag decides who the
utility is charged against, without touching the commission base.
Metering modes (shared master meter / individual submeter; prepaid token /
postpaid individual / postpaid shared split) and their shared-bill splits,
payment proofs and dispatch tracking live alongside it — see
**Utility bills editor** below.

### Copy-ready prompts

`GET /api/prompts?kind=tenant|caretaker|landlord` returns `{ text, shortText, whatsappUrl }`:

* **tenant** — itemised rent + water + power + arrears + penalty, the total, and
  every active rail with the *exact* account reference (`HFCB-04`).
* **landlord** — `direct_to_landlord`: rent received by the landlord, utilities
  collected on their behalf, commission due and the `COMMISSION` account to send
  it to. `agency_collected_remit`: the net payable and the batch reference.
* **caretaker** — the collection sheet for the units they manage.

Nothing in a prompt reveals a credential, and the platform brand line follows the
white-label setting.

### Utility bills editor (water metering & KPLC power)

`GET /api/utilities?plotId=…&billingPeriod=…` returns every active unit on a
plot with its bills, effective metering modes, per-unit bill rows (readings,
shares, M-Pesa proofs) and dispatch status; `GET /api/utilities?tenantId=…`
returns one tenant's bill. Plot and tenant reads are scope-checked with
`assertPlotScope`, so a caretaker/landlord only ever sees their own plots.

**Metering modes** (`plots.water_mode` / `plots.power_mode`, overridable per
unit with `tenants.*_mode_override`; office/owner only via `set_modes` /
`set_unit_modes`):

| Mode | What it does |
| --- | --- |
| `shared_master_meter` (water) | Capture the **master plot bill total** (+ optional master readings, billing period, split method) and split it across the units on the shared meter: equal, or custom occupant weights. The exact formula (`KES 12,000 ÷ 4 occupied units = KES 3,000 per unit`, rounding reconciled to the cent) is persisted on every unit bill and shown to the tenant. |
| `individual_submeter` (water) | Per-unit **Meter Number, Previous/Current Reading, Units Consumed, Rate per Unit** (or a direct bill amount) + billing period. |
| `individual_token` (power) | Each unit has its **own KPLC prepaid token meter**. Meter number is stored as a reference and the **20-digit tokens are logged** (amount, kWh, purchase date) in `utility_token_logs` — reference only: excluded from monthly electricity billing, arrears and payment-proof collection, and the tenant responsibility flag means it never auto-bills unless the agency charges it. |
| `shared_token_split` (power) | One **shared prepaid token meter** for the plot: capture the period's **total token spend**, the token reference notes and the kWh bought, and split that spend across the units on the shared meter with the exact `Total ÷ Units = Share` formula. |
| `individual_postpaid` (power) | End-of-month per-unit KPLC bill: **Account No. & Meter No., Previous/Current readings, units, rate/amount**, billing period and due date. |
| `shared_postpaid_split` (power) | End-of-month **master KPLC bill total** + account/meter split across the units on the shared KPLC account with the exact `Total ÷ Units = Share` breakdown. |

Legacy mode names (`prepaid_token`, `postpaid_individual`,
`postpaid_shared_split`) are still accepted and normalise onto the four
canonical power modes; migration **0010** backfills stored rows, so nothing is
ever written under a legacy name again.

**Shared captures honour per-unit overrides.** Only units whose *effective*
mode is the shared mode take a share: a unit overridden to its own submeter /
individual postpaid account is billed on its own, and a prepaid-token unit is
never charged a share at all (it stays reference-only). The `save_shared_bill`
response lists those units as `excluded`, the editor names them under the
capture card, and re-capturing a bill unwinds any stale share still sitting as
an excluded unit's current bill for the period — so nobody is ever
double-charged. Per-unit readings are rejected for shared-meter units (and a
direct `set_power` amount too): shared money only ever enters through the
master capture.

`POST /api/utilities` actions: `set_power`, `set_responsibility`, `set_modes`,
`set_unit_modes`, `save_shared_bill`, `save_shared_token`,
`save_unit_reading`, `set_prepaid_reference`, `log_token`, `parse_kplc_sms`,
`attach_payment_proof`, `dispatch_bill`, `dispatch_all`.

**Token log (`log_token`).** A prepaid purchase is recorded against the shared
plot meter (`tenantId` omitted) or a unit's own meter: 20-digit token, amount,
kWh, purchase date and notes. Tokens are **references, never charges** — the
shared meter's period total is what gets split — and duplicates are rejected by
the partial unique index `uq_utility_token_log`. `GET /api/utilities` returns
`tokenLogs` for the plot + period.

**KPLC SMS paste — no portal scraping.** `parse_kplc_sms` parses a pasted
KPLC monthly bill message (`src/lib/kplc-sms.ts`) and auto-fills account
number, meter number, previous/current readings, bill total, due date and
billing period. The **Reading sheet** tab lists each postpaid unit's saved
KPLC account/meter with one-tap copy for `*977#` / KPLC self-service lookup
and its previous reading; entering the current reading calculates consumption
and the charge automatically.

**Payment-proof paste (water & postpaid/token-split power).**
`attach_payment_proof` parses a forwarded M-Pesa confirmation SMS
(`src/lib/utility-payment-proof.ts`) for `tx_code`, amount, payer, timestamp and
the **destination** — recognising KPLC Prepaid `888880`, KPLC Postpaid `888888`,
ELDOWAS `174377` / `555700` and named rails in the text, falling back to the
agency/landlord utility account. It also lifts the **KPLC token + kWh** when the
message carries them.

Each proof is verified against the billed amount
(`verified_full | partial_payment | overpaid | amount_mismatch`); duplicate
`tx_code`s are rejected workspace-wide (partial unique index
`uq_utility_payment_proof_tx`), and the destination account, destination name
and M-Pesa code are saved on the bill row as proof (and echoed in the tenant
message). A proof paid to the wrong rail for the bill raises an advisory
warning; a KPLC token found on a shared token meter is filed in the token log
(a token that is already logged is reported, never stored twice). Individual
prepaid-reference units are still rejected — they have no bill to settle.

**Instant tenant dispatch.** Saving or splitting a bill builds the itemized
tenant message there and then: `save_shared_bill`, `save_shared_token` and
`save_unit_reading` return a `dispatches` preview for every unit they touched
(the editor names how many messages are ready). Each message shows the **total
plot bill that arrived**, **how it was split** (`Total ÷ Units = Share`) and the
tenant's exact share for shared bills; meter/account, readings, units and amount
for individual bills; token spend, token notes and kWh for a shared prepaid
meter; and exact payment instructions (KPLC `888888` + account, the plot's water
Paybill such as ELDOWAS, or the agency's utility rail — never KPLC's paybill for
a shared token share). `dispatch_bill` (one tenant) and `dispatch_all` (the
"Send All Plot Utility Bills" launcher) send or return the same text for
copy/WhatsApp. Status is tracked per tenant per billing period in
`utility_bill_dispatches` (`unsent` → `sent` → `resent`); each tenant row offers
preview / copy / one-click WhatsApp send.

Caretakers and office staff may set bills and readings (they read the meters);
field agents may not. Only the owner/office can change **who** a utility is
billed to or the metering **modes**. Setting a new month rolls the previous
bill into arrears, so an unpaid bill is never lost. The editor is the
"Utilities & billing" panel on **Settings → Payments & Rails**, and
`commissionableRent` in the snapshot always equals rent — utility charges and
their payment proofs never enter the commission base.

Pure-logic regression checks for this editor — cent-exact split math, the
shared-meter override filter, the KPLC SMS parser, M-Pesa proof parsing and
classification, and the white-label dispatch message — run with
`npx tsx scripts/smoke-utility.ts` (any `DATABASE_URL` value satisfies the
import; the script never opens a connection).

### Bulk paste reconciliation

`POST /api/payments/intake` `action: parse` takes pasted M-Pesa SMS / bank lines
and labels every row `verified | duplicate | unmatched | mismatch_suspected`:

* repeat payers are auto-matched on the normalised phone **or** the normalised
  name, preferring an `HFCB-04` style account reference when the SMS carries one;
* an already-used M-Pesa code is `duplicate`, a re-paste of the same line is
  `duplicate` too (and is still shown, never silently dropped);
* an amount that matches nothing, or a payer whose name and phone disagree with
  the matched tenant, is flagged `mismatch_suspected` with the reason;
* `action: post` writes the verified rows to the ledger (admin + `direct_write`
  only). Caretakers may paste and submit; landlords may not post.

The panel lives at **Admin → Settings → Payments & Rails**, as **Bulk paste** in
the caretaker portal and as **Bulk paste** in the landlord portal. A landlord
only ever matches payers inside their own plots (`scopedToOwnPlots: true`); a
line whose name matches but whose phone belongs to somebody else is labelled
`mismatch_suspected` and stays for the office, and only office staff with
`direct_write` can post.

### Three-stage receipts

`POST /api/payments/:id/stage` drives the stages
`under_review` → `agency_reviewed` → `final_approved`, or `voided` with
`{ reject: true }`. Every transition is recorded in `receipt_stage_events`,
unique on `(agency_id, payment_id, stage, submission_id)`:
replaying a stage with the same `submissionId` is a no-op (or `duplicate: true`
for a rejection), so a caretaker whose phone retries cannot produce two
provisional receipts or two rejection notices. A rejection notice goes out once
per submission.

## Signatures, stamps & e-signed documents

### Signature & stamp vault

**Settings → Signatures & Agreements** (`/settings/signatures`) holds one live
signature per signer inside each agency:

| Signer | Who sets it | Used on |
| --- | --- | --- |
| Agency (`agency_owner`) | The owner, in Settings | Every **approved** A4 + 80mm receipt, and the agent's signature block on agreements |
| Landlord | The landlord in the landlord portal, or the owner in Settings | Property management agreements and Stage-3 receipt sign-off |
| Tenant (optional) | The office | Tenancy agreement default signature |

Each signer can capture a signature three ways — **draw** (finger/stylus/mouse →
transparent PNG), **type** (script-font name) or **upload** a scanned PNG — and
attach a digital stamp: either a **generated seal** (entity name such as
`BENOM ENTERPRISES`, tagline, registration/ID, centre box text, ink colour and
rotation) or an **uploaded stamp PNG**.

Vault writes are owner-only (`staffCan(actor, "edit_paybill")`); landlords write
their own through the landlord portal (`POST /api/portal/<token>/signature`),
where the signer key is derived from the link's own plots — never from the
request body. Images must be real `data:image/...` URLs; a remote URL is
rejected so one agency can never point a document at somebody else's image.

### Signed receipts (tied to the approval state)

A receipt is only signed once the payment is **approved**. At approval time the
managing agent's signature and stamp are **snapshotted onto the payment row**
(`agency_signature_snapshot`, `agency_signer_name/title`, `agency_stamp_json`,
`approved_at`), so a reprint keeps the signature that actually approved it — a
later change in the vault cannot rewrite an old receipt.

* **Approved** → signature + signer name, role and approval timestamp print on
  the A4 sheet, the 80mm slip and the receipt modal. The generated stamp prints
  when `show_approval_stamp_on_receipts` is switched on for the agency.
* **Provisional** (`pending_approval`) → no signature at all; the slip prints
  `PROVISIONAL — PENDING APPROVAL`.
* **Landlord Stage-3 sign-off** → `POST /api/payments/:id/landlord-sign` writes
  the landlord's saved signature + stamp (`BENOM ENTERPRISES`) onto an approved
  receipt, and the receipt then prints both signatures.

### Agreements & online e-signing

`/settings/signatures` also hosts the agreements register. Two document types:

* **Property Management Agreement** — agency ↔ landlord: plot details, commission %,
  collection/remittance mode, receiving rail and the agency's statutory details.
* **Tenancy Agreement** — agency/landlord ↔ tenant: unit, rent, deposit, water and
  power terms, due day, notice period and the standard clauses.

Every document is created with an **immutable payload snapshot** (`payload_json`)
and its SHA-256 (`document_hash`). Lifecycle:

```
draft → pending_agency → pending_landlord / pending_tenant → executed (locked)
                                 ↘ voided → re-issued as …-v2
```

* **Tokenized signing links** — one per party (`/sign/document/<token>`), expiring
  after 14 days, stored only as a hash, burned on first use and revoked the
  moment the document is executed or voided. Tenants and landlords sign from a
  phone with no login.
* **Agency signs in the console** (or with its saved vault signature when the pad
  is left empty).
* **Locked once executed** — any change requires `void` (with a reason) and
  `re-issue`, which creates a new version rather than editing the signed one.
* **Immutable audit trail** (`esign_signatures`, append-only, unique per
  `(document, party)`): signer name, role, the exact signature/stamp snapshot,
  timestamp, IP, user-agent, the document hash at signing time and a per
  signature hash.
* **A4 print/export** at `/print/esign/<id>` — sealed hash, signature blocks,
  `Powered by Ambua Nest Realty` locked at the bottom and no Ambua Nest contact
  details on an external agency's document.

APIs: `GET/POST /api/signatures`, `GET/POST /api/esign`,
`GET/POST /api/esign/<id>` (`issue|sign|void|reissue|resend`),
`GET/POST /api/esign/sign/<token>` (public), `GET/POST /api/portal/<token>/signature`,
`POST /api/payments/<id>/landlord-sign`.

## Eldoret video marketplace & WhatsApp auto-matcher

Tenants watch verified walkthrough videos at `/houses` (www + portal, installable
PWA), agents register and upload at `/marketplace`, scouts post from the
least-privilege `/scout` portal, and Ambua Nest Realty approves agents /
moderates listings at `/marketplace/admin`. Scout registration and password
recovery use one hashed, expiring code delivered once to both SMS and WhatsApp;
the legacy Scout access-code sign-in is no longer exposed. Delivery and
idempotency are audited in `registration_verifications` (migration `0024`).
Clients who WhatsApp the business
number get the top 3 matching houses automatically
(`POST /api/webhooks/whatsapp`).

Listings show an **approximate location** ("1-Bedroom · Kisumu Road (near
Tamasha)") and always state that **viewing fee charges apply** — with the exact
KES amount when the agent published one (`viewingFeeKes`, migration `0023`) and
without a figure when they did not. Full details:
[`docs/video-marketplace.md`](docs/video-marketplace.md).

## Database / migrations

There is no migration runner: `src/db/bootstrap.ts` reconciles schema on boot using
idempotent DDL. This change set adds three **new** tables and their indexes:

| Table | Rows |
| --- | --- |
| `auth_sessions` | one row per live session — `token_hash` (SHA-256 of the cookie value, never the token), role, agency, landlord/caretaker/tenant scope, expiry, revocation timestamp |
| `portal_access_codes` | portal credentials — `code_hash`, role, scope names, label, expiry, revocation |
| `auth_events` | security audit trail — login success/failure, code minted/revoked, session revoked |
| `mpesa_ingestion_events` | one row per M-Pesa confirmation (callback or paste), with match strategy, confidence and review reasons |
| `whatsapp_messages` | outbound/inbound WhatsApp messages and their delivery status |

`audit_logs` gained `actor_portal`, `actor_scope`, `before_json`, `after_json`,
`ip_hash`, `user_agent`; `payments` gained `ingestion_event_id`. All additive.

Schema files live in `drizzle/` (baseline + idempotent sprint delta); see
`drizzle/README.md`. Runtime reconciliation remains `src/db/bootstrap.ts`.

Nothing existing was altered: no column renames, no drops, no destructive resets.
Existing data keeps working, and existing deployments simply gain login capability.

## Design system, portals & print

All presentation tokens live in `src/app/globals.css` (`@theme`), so components
use named utilities instead of hard-coded hex values.

| Token | Value | Used for |
| --- | --- | --- |
| `forest` | `#0F3D2E` | sidebar, dialog buttons, statement headers |
| `accent` | `#14532D` | hover state of forest buttons, focus rings |
| `canvas` | `#F8FAFC` | page background |
| `card` | `#FFFFFF` | cards and sheets |
| `group` | `#F1F5F9` | group/table headers, inert chips |
| `hairline` / `hairline-strong` | `#E2E8F0` / `#CBD5E1` | borders and rules |
| `collected` | `#047857` | paid / collected amounts |
| `arrears` | `#BE123C` | arrears, partial payments, "unpaid" states |
| `gold` | `#B45309` | management commission, collection-rate rail |

Utilities: `.num` (tabular figures for KES amounts, percentages, unit counts,
phone numbers and M-Pesa codes), `.tap-target` (44px minimum hit area on the
mobile portals), `.nav-section-label` (sidebar group captions), `.no-print`,
`.printable-sheet`, `.thermal-receipt`.

**Plot names are display-only title-cased.** `formatPlotName()` /
`toDisplayTitleCase()` in `src/lib/format.ts` turn `BENOM CHINESE`,
`Benom kokwas` and `Benom langas kisumu ndogo` into `Benom Chinese`,
`Benom Kokwas` and `Benom Langas Kisumu Ndogo` in headers, filter cards,
ledger groups, portals, receipts and statements. The raw database value is
never modified — it still drives ids, search, M-Pesa matching and exports.

### Console layout

- **Sidebar** (`DashboardSidebar.tsx`, 768px and wider): *Core*, *Tenancy*,
  *Documents* and *Settings*, each collapsible, with less used screens behind
  "more". It folds from 240px to a 64px icon rail; the choice is kept in
  `localStorage`. An amber dot or count means something is waiting for staff.
- **Phones** (`MobileNav.tsx`): Ledger, Payments, Tenants, Inspect and More, plus
  a floating **+ Record Payment**.
- **Top bar** (`DashboardTopBar.tsx`): month, sync dot, *View Mode* (role
  previews, portal pages, sign out), *Quick Add* and **+ Record Payment**.
- **Four KPI cards** (`KpiStrip.tsx`): rent collected (split into landlord direct
  and agency collected), active arrears, deposits in trust, occupancy with
  commission. Deposits are never added to rent. Each card opens its detail.
- **Ledger** (`LedgerBoard.tsx`): the search and filter bar stays in view, and
  each plot is one collapsible card. Clicking a unit opens `UnitDrawer.tsx`:
  Overview, Payments, Water, Agreement & photos.

### Moving a payment to the right unit

*Edit payment > Reassign plot / unit*, for owners and office managers only, calls
`POST /api/payments/[id]/reassign` with `fromTenantId`, `toTenantId`, a `reason`
(5 to 300 characters), and optionally `notifyOriginal` and `sendReceipt`.

- The row and its M-Pesa code stay, so nothing is voided. Split lines on the
  wrong unit move together.
- Balances, credits, arrears and payouts follow at once, and draft landlord
  statements are refreshed. An approved or paid statement keeps its figures and
  the reply carries a warning instead.
- Links to the old receipt stop working, and the move is audited as
  `payment_reassigned`.

### Matching a pasted SMS to a unit

`src/lib/payer-match.ts` compares the payer with saved payer aliases, tenant
phones, unit references and names. **Record Payment** selects the unit itself only
when an alias, phone or reference points to exactly one unit. A name match is only
offered as a suggestion, because names repeat.

### Printing

| Document | Layout |
| --- | --- |
| `ReceiptModal` | toggle **A4** (full branded receipt) or **80mm thermal**; thermal is monochrome, fill-free, dashed rules, no watermark |
| `LandlordStatementModal` | A4: letterhead, totals, **Commission vs. Net Landlord Payout** box, itemised unit table with M-Pesa refs, signature + stamp |
| `NoticesSection`, `ManagementLetterSection`, `AgreementPrintModal` | A4: letterhead, document title, date, reference, signature/stamp, `ComplianceFooter` |

Every printed document carries **AMBUA NEST REALTY**,
Reg `BN-P7SEBWY7`, KRA PIN `A017460595Z`, `eldorethousefinder.helpdesk@gmail.com`,
`+254 722 712 935`, the financial year end and the BRS SMS note, via
`ComplianceFooter`. "AMA" is never printed.

## Verification

See `SECURITY.md` for the full matrix (`curl` commands included).

## Startup / bootstrap troubleshooting

The schema is created by `src/db/bootstrap.ts` on the first request after a
deploy. If the dashboard ever shows **"Bootstrapping PostgreSQL tables & loading
workspace…"**, it now also shows the failure reason with a **Retry now** button,
and `/api/health` reports the database state.

- **Every** statement of the boot transaction runs inside its own PostgreSQL
  `SAVEPOINT` (`wrapClientInSavepoints()`), and a failure is rolled back to that
  savepoint *before* the error surfaces. A statement that cannot apply to an
  existing database is skipped with a
  `[Ambua Nest Bootstrap] Skipped optional step (…)` warning instead of aborting
  the transaction (`25P02 current transaction is aborted`).
- Transaction control (`BEGIN` / `COMMIT` / `ROLLBACK`) goes through the same
  wrapper, so the savepoint guard can never be silently bypassed.
- Check-constraints are added with `IF NOT EXISTS`-style `DO $$` guards filtered
  on **`conname` + `conrelid`** — a guard on `conname` alone can match a
  same-named constraint on another table.
- Concurrent boots are serialised with a transaction-scoped
  `pg_advisory_xact_lock`, so two workers cannot race `CREATE TABLE`/seed
  statements.
- A failed boot is replayed **once** from a clean transaction (Render restarts,
  failovers, "database system is starting up").
- Every boot logs its build id and records it in `schema_meta.bootstrap_version`;
  `/api/health` returns it as `bootstrapVersion`.

### Is Render serving the old build?

`GET /api/health` now answers that directly:

```json
{ "ok": true, "database": "connected", "tablesReady": true,
  "bootstrapVersion": "2026-12-19.2", "bootstrapReadyAt": "2026-12-19T08:50:44.916Z" }
```

If `bootstrapVersion` is missing or older than `BOOTSTRAP_VERSION` in
`src/db/bootstrap.ts`, the running deployment is stale — redeploy (Render → *Manual
Deploy → Clear build cache & deploy*). A fresh build logs
`[Ambua Nest Bootstrap] start — build 2026-12-19.2` and then
`committed — build 2026-12-19.2 applied successfully` at boot.

### Guards for future changes

```bash
npm run check:ddl          # static: guards, idempotency, savepoint wrapper in use
npm run verify:bootstrap   # runtime: needs DATABASE_URL (staging/scratch DB)
npm run check:secrets      # CI secret scan (working tree)
npm run check:audit        # CI production dependency audit (high+)
npm run test:platform-billing-security  # IDOR, tampering, replay, 429, kill switch
```

These checks run on every PR in `.github/workflows/security.yml`. Platform
billing (Till 9597373) security controls and the `MPESA_BILLING_KILL_SWITCH`
runbook are documented in `docs/platform-billing.md` and `SECURITY.md`.

`check:ddl` fails the build if anyone adds an unguarded `ADD CONSTRAINT`, a bare
`CREATE TABLE`/`CREATE INDEX`/`ADD COLUMN` in `drizzle/*.sql`, or removes the
savepoint wrapper. `verify:bootstrap` replays the production failure sequence
against a real database (duplicate `ADD CONSTRAINT` → 42710, then writes and core
tables must still work) and prints `RESULT: PASS`.

Details and a no-production verification recipe: `drizzle/README.md →
"Bootstrap transaction safety"`.

## Android TWA packaging

The app exposes `/manifest.webmanifest`, maskable icons under `/icons/`, and an online-only service worker (`/sw.js`). The worker never stores application pages or API responses; only the generic `offline.html` connectivity notice is cached. The root URL remains the TWA start URL and redirects authenticated sessions to the portal resolved from their server-side role. Existing portal and API authorization remains authoritative.

Configure these deployment variables when publishing an Android package:

- `ANDROID_TWA_PACKAGE_NAME` — exact Android application ID.
- `ANDROID_TWA_SHA256_FINGERPRINT` — signing certificate SHA-256 fingerprint used by `/.well-known/assetlinks.json`.
- `NEXT_PUBLIC_ANDROID_APK_URL` — public HTTPS URL for the APK download link on `/download`.

The Digital Asset Links endpoint returns `503` until both signing values are configured, avoiding an invalid association file. Update the fingerprint when the APK signing certificate changes.

## Ledger corrections and tenant links

The template text for the portal link is under [WhatsApp templates](#whatsapp-templates).

Creating an active tenant sends the link automatically. Its status (`sent`, `failed`, `skipped_no_phone`) shows under the phone number in **Tenants**, next to **Resend Link**.

**Payments** (agency owner and office manager only, reason required, audited):

- *Edit / Split* changes the category and billing month, or splits one payment into linked rows that share its transaction code. The parts must add up to the original amount.
- *Void* covers every row of a transaction. Voided rows leave all balances and stay in the *Voided payments* list.
- The recorded deposit and deposit payments are treated as the same money: the larger figure counts, never the sum.

**Units.** One live record is allowed per plot and unit number; `A3`, `a 3` and `Unit A-3` are the same unit. If the database already holds duplicates, the unique index is skipped at boot and created after the last one is cleaned up in **Tenants → Duplicate units**.

**Move-in photos after signing** are added as new, locked rows marked with the uploader and time. The signed agreement and earlier photos are never changed.

## WhatsApp templates

In WhatsApp Manager create each template as category **Utility**, language **English**
(`en`), and paste the text as it is. The same text, with a copy button, is under
**Settings → WhatsApp**. It lives in `src/lib/whatsapp-template-copy.ts`; if you edit
an approved template, change that file too.

**`tenant_portal_welcome`**. Sent once when a tenancy is active, with the private portal link.

```text
Hello {{1}}, your tenant account at {{2}} is ready.

Unit: {{3}}
Monthly rent: {{4}}
Your account page: {{5}}

The page shows your balance, receipts and water readings. The link is personal to your tenancy, so please keep it private.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Tenant name | Mary Wanjiku |
| `{{2}}` | Plot | Langas Plot A |
| `{{3}}` | Unit | A4 |
| `{{4}}` | Monthly rent | KES 6,500 |
| `{{5}}` | Portal link | https://rent.example.co.ke/portal/tenant/k3JxT9vQ2mLw8RzB5nYp |

**`rent_due_reminder`**. Sent before the due date to tenants with a balance.

```text
Hello {{1}}, this is your rent reminder for {{2}}.

Plot: {{3}}
Unit: {{4}}
Amount due: {{5}}
Due date: {{6}}
Pay to: {{7}}
Unit code: {{8}}

Your receipt is sent here once the payment is confirmed.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Tenant name | Mary Wanjiku |
| `{{2}}` | Billing month | January 2027 |
| `{{3}}` | Plot | Langas Plot A |
| `{{4}}` | Unit | A4 |
| `{{5}}` | Amount due | KES 6,940 |
| `{{6}}` | Due date | 5 Jan 2027 |
| `{{7}}` | Till or Paybill | Till 9597373 |
| `{{8}}` | Unit code | A4 |

**`rent_arrears_notice`**. Sent after the due date to tenants who still have a balance.

```text
Hello {{1}}, here is the account summary for {{2}}, Unit {{3}}.

Billing month: {{4}}
Due date: {{5}}
Outstanding balance: {{6}}
Pay to: {{7}}
Unit code: {{8}}

If you have already paid, reply with the M-Pesa code so that we can update your account.
```

| Variable | Meaning | Sample |
| --- | --- | --- |
| `{{1}}` | Tenant name | Mary Wanjiku |
| `{{2}}` | Plot | Langas Plot A |
| `{{3}}` | Unit | A4 |
| `{{4}}` | Billing month | January 2027 |
| `{{5}}` | Due date | 5 Jan 2027 |
| `{{6}}` | Outstanding balance | KES 3,440 |
| `{{7}}` | Till or Paybill | Till 9597373 |
| `{{8}}` | Unit code | A4 |

## Rent reminders and lockout protection

Set under **Rent Reminders** and off until you turn it on: the due day, a reminder some
days before it, an arrears notice some days after it, and an optional automatic lockout
penalty. Each step runs once per tenant and month. Tenants with nothing to pay are
skipped, and *Payment Plan / Pause Lockout Penalty* on a tenant stops the automatic
penalty for that tenant.

The server checks hourly, between 08:00 and 19:00 Kenyan time. A free Render service
sleeps when nobody uses it, so schedule the cron endpoint above once a day as well.

## Move-out and deposit settlement

*Initiate Move-Out / Vacate* opens a settlement: move-in and move-out photos side by
side, deposit less rent arrears, unpaid water, cleaning and damage. Rent and water come
from the ledger. Any change of figures clears both signatures. Completing it needs the
tenant's and a staff member's signature, plus the M-Pesa code when money is refunded. It
closes the tenant's portal link and leaves the unit vacant.

## Field work without a signal

Caretakers open their portal link once while online. After that the unit list, water
readings and unit photos work at `/field` or at the same link without a signal, and
saved entries upload when the phone is back online.

## 80mm receipts

`/print/thermal/<paymentId>` prints on an 80 mm roll. In the print dialog choose the
receipt printer, margins *Default* and scale *100%*. The QR code opens `/verify/<token>`.
