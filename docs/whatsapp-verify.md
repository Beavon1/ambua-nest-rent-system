# WhatsApp webhook verification (`hub.challenge`) — runbook

Meta's subscription handshake is a `GET` that either echoes `hub.challenge`
(200) or fails (403/503). Because it is the only thing standing between
"Meta says the callback is verified" and "Meta retries forever", a false 403
must be diagnosable from a single log line.

## The two callback URLs (both first-class)

| Path | Purpose |
| --- | --- |
| `GET/POST /api/whatsapp/webhook` | Platform callback URL, routed per event by `phone_number_id` / WABA id. |
| `GET/POST /api/whatsapp/webhook/<routing-key>` | Per-agency callback URL; the agency's own stored verify token is accepted in addition to the platform token. |
| `GET/POST /api/webhooks/whatsapp` | Marketplace auto-matcher alias (HMAC `X-Hub-Signature-256` on POST). |

All three share **one** handshake implementation: `src/lib/whatsapp-verify.ts`.
They previously disagreed — `/api/whatsapp/webhook` honoured only
`WHATSAPP_VERIFY_TOKEN` and compared with `===`, while
`/api/webhooks/whatsapp` also honoured `WHATSAPP_WEBHOOK_VERIFY_TOKEN`. That is
how "the variable is set correctly" and "the webhook still returns 403" can
both be true.

## One curl

```bash
curl -i "https://portal.ambuanestrealty.co.ke/api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=$WHATSAPP_VERIFY_TOKEN&hub.challenge=12345"
```

| Status | Body | Meaning |
| --- | --- | --- |
| `200` | `12345` | Handshake works. Meta will accept the callback URL. |
| `403` | `{"ok":false,"error":"Webhook verification failed (invalid hub.verify_token)."}` | The process holds a **different** token than the one sent (or mode/challenge is wrong). |
| `503` | `{"ok":false,"error":"Webhook is not configured for this deployment."}` | No token is configured at all in production. |
| `404` | `{"ok":false,"error":"Unknown WhatsApp callback URL."}` | Only for `/<routing-key>` with a key that does not exist. |

`403` vs `503` is the split that answers "is the variable missing, or is it the
wrong value?" — they used to look identical.

## Reading the debug line

Every attempt logs one line, prefixed `[WA Verify Debug]`. Tokens are **never**
printed; only their length and a truncated SHA-256, which is enough to compare
two values without leaking either.

```
[WA Verify Debug] outcome=ok mode=subscribe challenge=present provided(len=32 sha256=647005db0952) expected=[len=32 sha256=647005db0952] env=[WHATSAPP_VERIFY_TOKEN]
```

- `provided` — normalised `hub.verify_token` from the request.
- `expected` — every token this process accepts (agency token first, then the
  platform variables, in priority order).
- `env` — which accepted variable names are populated.
- `outcome` — `ok`, `token_mismatch`, `bad_mode`, `missing_challenge`,
  `not_configured`.

| Log | Diagnosis | Fix |
| --- | --- | --- |
| `outcome=token_mismatch`, `expected=[]` | Variable empty in the running process | Set it on the service, then **redeploy** (Render only restarts with new env on a deploy). |
| `outcome=token_mismatch`, `provided` ≠ every `expected` | Runtime value is a different/older string | Re-paste the value; save. |
| `outcome=token_mismatch`, `provided` == `expected` | Cannot happen any more: formatting noise (trailing newline, wrapping quotes, NBSP, BOM, zero-width space, smart quotes) is normalised on **both** sides. | Upgrade the deployment. |
| `outcome=not_configured` with `env=[none]` | Not set | Set `WHATSAPP_VERIFY_TOKEN`. |
| `env=[WHATSAPP_WEBHOOK_VERIFY_TOKEN]` only | Using the legacy alias | Works now; rename to `WHATSAPP_VERIFY_TOKEN` for clarity. |
| No `[WA Verify Debug]` line at all in the logs | The running build is **not** this code | Redeploy; confirm with `GET /api/health` → `bootstrapVersion`. |

## Accepted variable names

In priority order (`WHATSAPP_VERIFY_TOKEN_ENV_KEYS`):

1. `WHATSAPP_VERIFY_TOKEN`
2. `WHATSAPP_WEBHOOK_VERIFY_TOKEN`
3. `META_WHATSAPP_VERIFY_TOKEN`
4. `WHATSAPP_HUB_VERIFY_TOKEN`

The legacy shared secret `ambua-nest-verify` is only accepted outside
production; production never falls back to a guessable value.

## What is *not* the cause (checked)

- **`next.config.ts`** — security headers only. No `rewrites`, `redirects` or
  `basePath`, so `/api/whatsapp/webhook` is never rewritten to another path.
- **`src/middleware.ts`** — the matcher does cover `/api/*`, but its only 403s
  are a scout-only cookie, a disallowed browser `Origin`, and the Daraja IP
  allowlist (which applies to `/api/webhooks/mpesa/` only). Meta's server-to-
  server `GET` sends no `Origin` and no scout cookie, so it passes through.
  There is no `proxy.ts`.
- **Duplicate handlers** — `/api/whatsapp/webhook` and `/api/webhooks/whatsapp`
  are separate routes, not duplicates of the same URL; both now use the same
  evaluator, so they cannot disagree.
- **env/secret files** — no `.env*` file is committed, `dotenv` is only imported
  by `scripts/backfill-house-requests.ts`, and `render.yaml` declares only
  `NODE_ENV` and `DATABASE_URL`. Dashboard variables are the only runtime
  source; nothing can silently override them.

## Tests

```bash
npm run test:whatsapp-verify   # 11 cases: normalisation, aliases, 403/503 split, debug line
npm run test:marketplace       # keeps verifyWebhookChallenge()'s contract
```
