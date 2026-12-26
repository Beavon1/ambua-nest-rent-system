# Client house-match alerts

House requests are opt-in. The public form stores `alertOptIn`, ordered channels (`web_push`, `whatsapp`, `sms`), allowed unit tags, `selectedAreas` and a maximum monthly budget.

### `selectedAreas` contract

- The location chips are strictly **additive**: tapping Kapsoya, Marura, Ndupawa and Teleview in sequence keeps all four active. Tapping an active chip removes it.
- The record stores `selectedAreas` as either the canonical labels (`["Kapsoya","Marura","Ndupawa","Teleview"]`) or the single sentinel `["all"]` for **All Areas**. The two never mix.
- `All Areas` clears every individual pick; picking a specific area auto-clears `All Areas`.
- Spelling aliases normalize before storage: `Capsoya`/`capsoya` → `Kapsoya`, `Dupawa`/`dupawa` → `Ndupawa`, `Kisumu Rd Eldoret` → `Kisumu Road` (`canonicalArea()` in `src/lib/marketplace/constants.ts`).
- The same helpers (`toggleAreaSelection`, `isAllAreasActive`, `parseSelectedAreas`, `selectedAreasInclude`, `storedSelectedAreas`, `selectedAreaLabels`) drive the public form, the `/houses` in-feed sheet, the marketing-site bundle and the Scout filter, so the chip group cannot drift per surface.
- API aliases `preferredAreas` (and `preferredCorridors`) still parse for older clients; `selectedAreas` wins when both are present.

The public and Scout Portal selectors feature Kapsoya, Marura, Ndupawa, Teleview, Kisumu Road, Iten Road, Pioneer, Elgon View, Langas and Racecourse, followed by the remaining Eldoret areas. The Scout Portal shows a live open-request count on the Client Requests tab and renders each request’s `selectedAreas` as compact pills — or one `All Eldoret Areas` badge for `["all"]`. Existing requests and WhatsApp auto-matcher leads are not implicitly opted in. Single rooms are rejected; the supported tags are Bedsitter, 1–5 Bedroom, Own Compound and Commercial Shop. Studio/Other remain available for legacy, non-alert requests.

## Matching and delivery

- A live, available, public, non-blocked listing from a verified agent creates a publication outbox event. Approval, marking available, visibility changes and agent verification are covered; ordinary edits and re-confirmations do not requeue a listing.
- The matcher uses canonical Eldoret area names, the public `listingTags` derivation (including compound/bedroom combinations), and `monthlyRentKes <= maxBudgetKes`.
- A request matches the listing’s canonical area when `selectedAreas` contains `all` **or** the listing’s area is inside the selected list. Unit-tag overlap (OR) and the budget ceiling still apply to All Areas requests.
- The Scout board (`GET /api/house-requests`) returns `selectedAreas` per row and includes `["all"]` requests in every area filter, so multi-corridor and All-Eldoret demand is never hidden. Phone-unlock matching (`isMatchingLiveUnit`) applies the same rule.
- Delivery is deduplicated per client/listing for its lifetime. The default durable per-client limits are 60 minutes between sends and 5 per EAT day. A row lock/lease prevents concurrent workers from sending the same client multiple alerts.
- Web Push is tried first when selected and subscribed; only one browser is notified, and another is tried only after a definitive rejection. WhatsApp and SMS are fallback hooks only when selected and configured. Missing channels remain queued for configuration/browser permission; ambiguous provider failures retry the same channel with backoff instead of immediately sending through another channel. Hook providers should honor the stable `Idempotency-Key: house-alert:<delivery-id>`.
- The worker runs every minute in the Node process and can also be called via `GET` or `POST /api/cron/house-alerts` with `Authorization: Bearer <HOUSE_ALERT_CRON_SECRET or CRON_SECRET>`. In production it is disabled without a secret. Schedule it externally if the host sleeps.

## Consent and controls

Every alert includes the agency desk `0722712935` and a management link. The link opens pause, unsubscribe and resume controls; Web Push notifications also expose Pause and Unsubscribe actions. The marketplace WhatsApp webhook accepts exact `STOP`/`UNSUBSCRIBE`, `PAUSE` and `START`/`RESUME` commands from known opted-in clients. Pause and unsubscribe are global for the phone; a later explicit form opt-in can resume consent. The bearer token is random (only its SHA-256 hash is stored) and expires after 365 days; each alert gets a fresh link.

Canonical listing links use `https://ambuanestrealty.co.ke/houses/?listing=<internal-listing-id>`; the public page also accepts listing codes. The M-Pesa Till is never added to alerts.

## Environment

| Variable | Purpose |
| --- | --- |
| `HOUSE_ALERT_VAPID_PUBLIC_KEY` / `HOUSE_ALERT_VAPID_PRIVATE_KEY` | Web Push VAPID keys; `VAPID_PUBLIC_KEY` / `VAPID_PRIVATE_KEY` are accepted aliases. Generate with `npx web-push generate-vapid-keys`. |
| `HOUSE_ALERT_VAPID_SUBJECT` | Optional VAPID contact URL, default `mailto:management@ambuanestrealty.co.ke`; `VAPID_SUBJECT` is also accepted. |
| `HOUSE_ALERT_MANAGE_BASE_URL` | Optional HTTPS management page, default `https://portal.ambuanestrealty.co.ke/houses`. |
| `HOUSE_ALERT_WHATSAPP_WEBHOOK_URL` / `HOUSE_ALERT_WHATSAPP_WEBHOOK_TOKEN` | Optional outbound WhatsApp hook; receives JSON `{event, idempotencyKey, channel, to, message, listingId, listingCode, listingUrl, manageUrl, deskPhone, title, area, rentKes}`. |
| `HOUSE_ALERT_WHATSAPP_TEMPLATE` / `HOUSE_ALERT_WHATSAPP_TEMPLATE_LANGUAGE` | Optional approved Meta template (default language `en`). Body variables: title, area, monthly rent, listing URL, desk phone, management URL. Uses existing `WHATSAPP_CLOUD_ACCESS_TOKEN`/`WHATSAPP_TOKEN` and `WHATSAPP_PHONE_NUMBER_ID`/`WHATSAPP_BUSINESS_PHONE_NUMBER_ID`. Without a hook or approved template, proactive WhatsApp is left queued. |
| `HOUSE_ALERT_SMS_WEBHOOK_URL` / `HOUSE_ALERT_SMS_WEBHOOK_TOKEN` | Optional outbound SMS hook; `HOUSE_ALERT_SMS_GATEWAY_URL` / `HOUSE_ALERT_SMS_GATEWAY_TOKEN` are aliases. Falls back to `SMS_GATEWAY_URL`, `SCOUT_SMS_GATEWAY_URL`, then `BILLING_REMINDER_SMS_URL` with their matching tokens. |
| `HOUSE_ALERT_WEBHOOK_ALLOWED_HOSTS` | Comma-separated extra HTTPS hook hosts; `MPESA_ALLOWED_OUTBOUND_HOSTS` is also respected. |
| `HOUSE_ALERT_PUSH_ENDPOINT_HOSTS` | Optional extra exact HTTPS push-service hosts (standard FCM, Mozilla, Apple and Windows hosts are built in). |
| `HOUSE_ALERT_RATE_LIMIT_MINUTES` / `HOUSE_ALERT_DAILY_LIMIT` | Optional overrides, default `60` / `5`. |
| `HOUSE_ALERT_CRON_SECRET` | Optional dedicated cron bearer secret; falls back to `CRON_SECRET`. |

The GitHub Pages `www-site/houses/index.html` and `www-site/sw.js` are separate from the portal bundle. Copy both to the marketing site; the incremental houses patch remains synchronized in `www-site/ambuanestrealty-site.patch`.
