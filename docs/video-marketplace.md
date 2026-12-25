# Eldoret Video House-Hunting Marketplace & WhatsApp Auto-Matcher

Phase 1 + Phase 2 of the CribHunter-style marketplace for Ambua Nest Realty.

| Surface | URL | Who |
| --- | --- | --- |
| Public video feed (PWA) | `https://www.ambuanestrealty.co.ke/houses` (static bundle in `www-site/`) and `https://portal.ambuanestrealty.co.ke/houses` | Tenants |
| Agent workspace | `https://portal.ambuanestrealty.co.ke/marketplace` | Any signed-in agency workspace (register → pending → verified) |
| Verification & moderation queue | `https://portal.ambuanestrealty.co.ke/marketplace/admin` | Platform owner only (Beavon Atambo / Ambua Nest Realty) |
| WhatsApp auto-matcher webhook | `https://portal.ambuanestrealty.co.ke/api/webhooks/whatsapp` | Meta Cloud API |

## Data model (migration `drizzle/0020_video_marketplace.sql`)

* `marketplace_agents` — `id, agency_id, user_id, full_name, agency_name, phone (254…), whatsapp_phone, id_or_brs_ref, eldoret_areas text[], verification_status (pending|verified|suspended), verified_by, verified_at, created_at`.
  Unique on `phone` and on `(agency_id, user_id)` — one profile per portal login.
* `property_listings` — `listing_code (ANR-ELD-001…)`, `agent_id`, `title`, `unit_type` (**bedsitter | 1br | 2br | 3br_plus | commercial_shop** — single rooms are rejected by a CHECK constraint *and* `validateUnitType()`), `eldoret_area`, `monthly_rent_kes`, `deposit_kes`, `video_url`, `thumbnail_url`, `photo_urls jsonb`, `amenities jsonb`, `availability_status (available|reserved|taken)`, `moderation_status (pending|live|rejected|archived)`, `last_confirmed_at`, `views_count`.
* `house_requests` — tenant leads from the web form, the "Is this still available?" button (`source = availability_check`) and the WhatsApp matcher when nothing matched (`source = whatsapp`).
* `whatsapp_inbound_log` — `message_id` primary key = replay protection; stores `parsed_intent`, `matched_listing_ids`, `reply_status`, `replied_at`.

Beavon Atambo (`Ambua Nest Realty`, `+254 722 712 935`) is seeded as `ambua-nest-primary-agent`, **verified**, bound to the platform-owner workspace. The seed is replayable (`ON CONFLICT DO UPDATE`) and also runs from `src/db/bootstrap.ts`.

## Publishing rules (fail closed)

* Only a `verified` agent's listing goes `live`. Pending/suspended agents can still upload — the listing is saved as `pending` and flips to `live` automatically when Beavon verifies the agent (`publishPending: true`).
* Suspending an agent hides all of their live listings immediately.
* Approving a listing whose agent is not verified is refused (`409 AGENT_NOT_VERIFIED`).
* Agents can only edit / mark-taken / archive listings with their own `agent_id` (`canManageListing`). The platform owner moderates every listing.
* Editing identity fields (phone, ID/BRS) on a verified profile drops it back to `pending`.

## Storage (Cloudflare R2)

`POST /api/marketplace/uploads/presign` → `{ uploadUrl, headers, publicUrl }`. The browser `PUT`s the file straight to R2; the signature covers `Content-Type`, so only `video/mp4`, `video/webm`, `video/quicktime`, `image/jpeg`, `image/webp` can be stored. Declared size is checked before signing (200 MB video / 8 MB image) and the listing endpoints `HEAD` the object to confirm the real size before accepting the URL. Listings may only reference URLs under `R2_PUBLIC_URL`.

R2 bucket CORS (set once in the Cloudflare dashboard):

```json
[{ "AllowedOrigins": ["https://portal.ambuanestrealty.co.ke"], "AllowedMethods": ["PUT"], "AllowedHeaders": ["content-type"], "MaxAgeSeconds": 3600 }]
```

## Public API

| Endpoint | Notes |
| --- | --- |
| `GET /api/public/listings?type=1br&area=Langas,Kapsoya&max_rent=12000&code=ANR-ELD-001&limit=20&offset=0` | Live listings from verified agents, available first. 120 req/min per IP. 30 s CDN cache. |
| `GET /api/public/listings/ANR-ELD-001?view=1` | One listing (taken ones included); `view=1` bumps `views_count`. |
| `POST /api/public/house-requests` | `{ clientName, clientPhone, unitType, preferredAreas[], maxBudgetKes, notes, listingCode }`. 10 per 10 min per IP, honeypot field `website`. |

Browser origins are limited to `https://www.ambuanestrealty.co.ke` and `https://portal.ambuanestrealty.co.ke` (edge middleware + route-level CORS). Add more with `PUBLIC_API_EXTRA_ORIGINS`.

## WhatsApp auto-matcher

1. In Meta → WhatsApp → Configuration set the callback URL to `https://portal.ambuanestrealty.co.ke/api/webhooks/whatsapp` and the verify token to `WHATSAPP_VERIFY_TOKEN`. Subscribe to `messages`.
2. `WHATSAPP_APP_SECRET` **must** be set — the route answers `503` without it and `401` on a bad `X-Hub-Signature-256`.
3. Every `messages[].id` is inserted into `whatsapp_inbound_log` with `ON CONFLICT DO NOTHING`; a retry/replay is ACKed with `200` and never answered twice.
4. The reply is sent after the `200` is flushed (`after()`), via `WHATSAPP_PHONE_NUMBER_ID` + `WHATSAPP_CLOUD_ACCESS_TOKEN`.

Understood phrases: `bedsitter`, `1br / one bedroom / 1 bed`, `2br / two bedroom`, `3br / three bedroom`, `shop / duka / stall`; estates Pioneer, Langas, Kapsoya, Racecourse, West Indies, Annex, Elgon View, Kisumu Road, Kimumu, Kahoya, Action, Town/CBD (+ aliases like `cbd`, `westy`, `kisumu rd`); budgets `10k`, `15,000`, `ksh 12000`, `under 20000`, `20000/=`; listing codes `ANR-ELD-007` → availability answer.

Reply = top 3 available houses (title, unit, estate, rent, deposit, verified agent, last-confirmed, `https://www.ambuanestrealty.co.ke/houses?code=…`) + the filtered search URL (`/houses?type=…&area=…&max_rent=…`). No match → link to post a House Request (`/houses?…#request`) and the lead is saved automatically.

## Tests

```bash
npm run test:marketplace   # DDL idempotency, publishing block, ownership, filters, parser, HMAC, replay protection, R2 presign vector, CORS
npm run check:ddl          # repository-wide DDL guard (includes 0020)
```
