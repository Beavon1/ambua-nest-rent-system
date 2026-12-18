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

## Signing in

Authentication is **server-side sessions only** — no role, agency or owner name is
ever accepted from a request header or body. See `SECURITY.md` for the model.

| Who | Entry point | Credential |
| --- | --- | --- |
| Agency admin | `/login` | Admin **access code** (`ANR-XXXX-XXXX`) |
| Landlord | `/portal/landlord` | Landlord portal code |
| Caretaker | `/portal/caretaker` | Caretaker portal code |
| Tenant | `/portal/tenant` | Tenant portal code |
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
| `WHATSAPP_VERIFY_TOKEN` | for webhook | Meta `hub.verify_token`. **In production the webhook refuses to verify when this is unset (503).** |
| `WHATSAPP_APP_SECRET` | recommended | Enables `X-Hub-Signature-256` HMAC verification of inbound WhatsApp payloads |
| `MPESA_CALLBACK_TOKEN` | recommended | Shared secret for the Daraja callback (`?token=` or `x-ambua-callback-token`). Unset = callbacks accepted unsigned (Safaricom does not sign C2B). |
| `WHATSAPP_AI_API_KEY` etc. | optional | Outbound WhatsApp AI provider settings (unchanged) |
| `DATABASE_SSL_CA` | optional | PEM CA bundle; enables certificate verification |
| `DATABASE_SSL_REJECT_UNAUTHORIZED` | optional | `true` / `false`, overrides the TLS policy |
| `DATABASE_SSL` | optional | `false` disables TLS entirely (local only) |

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
```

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

## WhatsApp delivery log

`whatsapp_messages` records every receipt, reminder, notice and AI reply with its
`wa_message_id`, then advances `queued → sent → delivered → read` (or `failed`)
from Meta's status callbacks. Inbound messages are deduplicated on
`wa_message_id` before the AI runs, so a webhook retry never sends a second
reply.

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

## Verification

See `SECURITY.md` for the full matrix (`curl` commands included).
