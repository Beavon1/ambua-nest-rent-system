# Security model

This document describes how authorization works after the hardening pass, what to
verify, and the trade-offs that remain.

## 1. Identity: server-side sessions only

* A session is a random 32-byte token in the cookie `ambua_session`
  (`HttpOnly`, `SameSite=Lax`, `Secure` in production, `Path=/`).
* The database stores **only** `sha256(token)` (`auth_sessions.token_hash`), so a
  database leak cannot be replayed against the app.
* TTLs: admin 12 h, portal (landlord/caretaker/tenant) 30 days. Revoking a scope
  (`revokeSessionsForScope`) deletes every session for it.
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

`src/middleware.ts` redirects anonymous visitors of `/` and `/portal*` to
`/login?next=…`. It is a UX gate only — real checks happen per request.

**TLS:** `src/db/index.ts` no longer unconditionally disables certificate
verification. Set `DATABASE_SSL_CA` (PEM, `\n` allowed) to enable full verification;
`DATABASE_SSL_REJECT_UNAUTHORIZED=true|false` overrides. Without a CA the previous
behaviour is preserved so existing Render deployments keep connecting, and a warning
is logged at startup.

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
