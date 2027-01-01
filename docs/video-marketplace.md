# Eldoret Video House-Hunting Marketplace & WhatsApp Auto-Matcher

Phase 1 + Phase 2 of the CribHunter-style marketplace for Ambua Nest Realty.

| Surface | URL | Who |
| --- | --- | --- |
| Public video feed (PWA) | `https://www.ambuanestrealty.co.ke/houses` (static bundle in `www-site/`) and `https://portal.ambuanestrealty.co.ke/houses` | Tenants |
| Agent workspace | `https://portal.ambuanestrealty.co.ke/marketplace` | Any signed-in agency workspace (register → pending → verified) |
| Verification & moderation queue | `https://portal.ambuanestrealty.co.ke/marketplace/admin` | Platform owner only (Beavon Atambo / Ambua Nest Realty) |
| WhatsApp auto-matcher webhook | `https://portal.ambuanestrealty.co.ke/api/webhooks/whatsapp` | Meta Cloud API |

## Data model (migrations `drizzle/0020_video_marketplace.sql` and `drizzle/0021_tiktok_integration.sql`)

* `marketplace_agents` — `id, agency_id, user_id, full_name, agency_name, phone (254…), whatsapp_phone, id_or_brs_ref, eldoret_areas text[], verification_status (pending|verified|suspended), verified_by, verified_at, created_at`.
  Unique on `phone` and on `(agency_id, user_id)` — one profile per portal login.
* `property_listings` — `listing_code (ANR-ELD-001…)`, `agent_id`, `title`, `unit_type` (**bedsitter | 1br | 2br | 3br_plus | commercial_shop** — single rooms are rejected by a CHECK constraint *and* `validateUnitType()`), `eldoret_area`, `monthly_rent_kes`, `deposit_kes`, `viewing_fee_kes` (nullable, migration 0023), `video_url`, `thumbnail_url`, `photo_urls jsonb`, `amenities jsonb`, `availability_status (available|reserved|taken)`, `moderation_status (pending|live|rejected|archived)`, `last_confirmed_at`, `views_count`.
* `house_requests` — tenant leads from the web form, the "Is this still available?" button (`source = availability_check`) and the WhatsApp matcher when nothing matched (`source = whatsapp`).
* `whatsapp_inbound_log` — `message_id` primary key = replay protection; stores `parsed_intent`, `matched_listing_ids`, `reply_status`, `replied_at`.

Beavon Atambo (`Ambua Nest Realty`, `+254 722 712 935`) is seeded as `ambua-nest-primary-agent`, **verified**, bound to the platform-owner workspace. The seed is replayable (`ON CONFLICT DO UPDATE`) and also runs from `src/db/bootstrap.ts`.

## TikTok integration (migration `0021`)

* **Agents:** a verified Eldoret agent (or platform admin) connects a TikTok username on their profile. The handle is stored without `@`; `""` disconnects. Unverified agents get `403 TIKTOK_REQUIRES_VERIFICATION`; malformed handles get `400 TIKTOK_HANDLE_INVALID`.
* **Listings:** media is either an uploaded R2 `video_url` or a TikTok video, never both and never neither (`MEDIA_CONFLICT` / `MEDIA_REQUIRED`). The client never supplies `tiktok_video_id`. The server parses the link (`https://www.tiktok.com/@user/video/{id}` or a `vm.tiktok.com` share link) and stores the canonical `videoId`, handle, and URL.
* **Share links:** `vm.tiktok.com` is resolved with manual redirect hops, limited to TikTok hosts, at most 3 hops, with a 5 s timeout (`resolveTikTokShortLink`). Failures return `TIKTOK_LINK_INVALID`.
* **Public feed:** a listing with a stored `video_url` always plays the native `<video>` player — never a TikTok iframe. Only TikTok-only listings (no stored MP4) render `https://www.tiktok.com/player/v1/{id}?controls=1&rel=0` in a lazily loaded iframe (`frame-src https://www.tiktok.com` is allowed in both CSPs). Cards show a TikTok profile button and an "Open on TikTok" link next to Call and WhatsApp.
* **Deep links:** `/houses?code=ANR-ELD-001` focuses one house and `/houses?agent=ambuanestrealty` focuses one agent's feed. The agent key matches agency name, TikTok handle, or agent id after lowercasing and stripping non-alphanumerics. `generateMetadata` sets `og:title`, `og:description`, and `og:image` from the listing or agent summary. Phone numbers are never included in metadata.

## TikTok → native MP4 import (TikTok link import)

Posting the walkthrough on TikTok no longer means embedding TikTok. Pasting a
link in the New Video Listing form (Agent Workspace) or Post Unit form (Scout
Portal) and tapping **Auto-fill & import video** extracts the clean,
watermark-free MP4, stores it in the marketplace bucket and attaches it to the
listing exactly like a manual upload — so the public feed plays our own player.

| Step | Detail |
| --- | --- |
| Endpoints | `POST /api/marketplace/import-tiktok` (agents) and `POST /api/scout/import-tiktok` (scouts — the edge keeps scout-only sessions off `/api/marketplace/*`). Both share `handleImportTikTok`, which requires the same signed-in scout/agent scope as publishing and is rate limited (12 / 15 min per agent, 24 / 15 min per IP). |
| Links | `tiktok.com`, `www.tiktok.com`, `m.tiktok.com`, `vm.tiktok.com`, `vt.tiktok.com`, `/t/{code}`, `/video/{id}`, `/v/{id}.html` — short links are resolved with the existing manual-hop resolver. |
| Extractor | `TIKTOK_EXTRACTOR_API_URL`, default `https://www.tikwm.com/api/` (called as `?url=<link>`; a `{url}` template is also accepted). https only. `play`/`hdplay` are used; the watermarked `wmplay` stream never is. |
| Download | https only, host allowlist (`*.tiktokcdn.com`, `*.tiktokv.com`, `*.tiktokv.us`, `*.tikwm.com`, `*.byteoversea.com`, `*.ibytedtos.com`, `*.muscdn.com`, `*.douyinpic.com`, plus the extractor's own host), every redirect hop re-validated, `Content-Type` must be `video/mp4`, and the body is streamed with a hard 200 MB cap (`Content-Length` checked first). Nothing else is stored. |
| Storage | Same backend as `POST /api/marketplace/uploads/presign`: same bucket, same `listings/<agentId>/<yyyy>/<mm>/video-<random>.mp4` key shape, same MIME allowlist and size caps (`putR2Object` reuses the presigned-PUT signer). The cover is stored as `image/jpeg` / `image/webp` (≤ 8 MB) and returned as `coverUrl`, so a listing with no manual cover photo still has a poster. |
| Response | `{ videoUrl, videoKey, coverUrl, coverKey, tiktokVideoUrl, tiktokVideoId, parsed, fields, warnings, message }` — the same flat field set the caption preview returns, with `viewingFeeKes: null`. |
| Failures | Typed + actionable, so the form can offer the manual **Upload video** fallback: `TIKTOK_PRIVATE` (private / region-locked / removed), `TIKTOK_SLIDESHOW` (photo post, no MP4), `TIKTOK_NO_VIDEO`, `TIKTOK_VIDEO_TOO_LARGE`, `TIKTOK_VIDEO_NOT_MP4`, `TIKTOK_MEDIA_UNREACHABLE`, `TIKTOK_EXTRACTOR_UNREACHABLE`, `STORAGE_NOT_CONFIGURED` (503), `TIKTOK_UPLOAD_FAILED`. |

Publishing stays `POST /api/marketplace/listings` (or `/api/scout/listings`).
The form submits the imported `videoUrl` **plus** the canonical
`tiktokVideoUrl` **plus** `tiktokImport: true`:

* `planListingMedia` accepts that pair only via `platformImportedVideo`, and
  keeps both the stored MP4 (native player) and the TikTok link (attribution,
  "Open on TikTok", Anti-Scam Audit handle/denylist checks). Any other
  video + TikTok combination still answers `MEDIA_CONFLICT`, and a TikTok link
  alone still answers `VIDEO_FIRST_REQUIRED` for R2-capable accounts.
* `scout_only` accounts still cannot upload media (presign stays admin-only),
  but they **may** publish a walkthrough the platform imported for them: the
  route re-verifies storage is configured, the URL is inside `R2_PUBLIC_URL`,
  the object key is inside `listings/<agentId>/`, and the bytes are really an
  MP4 before `platformImportedVideo` unlocks. Everything else keeps
  `SCOUT_R2_UPLOADS_DISABLED`.
* Guardrails unchanged: single-room listings are still rejected
  (`validateUnitType`), the viewing fee is **never** auto-filled from a TikTok
  caption (`TIKTOK_IMPORT_FEE_NOTE`) and public cards only show a figure the
  scout entered themselves, and no M-Pesa Till / personal payment details are
  ever part of an import response, share message, alert or booking flow. The
  agency desk line stays `0722712935`.

## Viewing fee + approximate locations (migration `0023`)

Eldoret agents charge a viewing fee, so tenants see that **before** they call,
and the location stays approximate so nobody pays a fee to a gate that is not
the house they were shown.

* **`property_listings.viewing_fee_kes`** — `INTEGER NULL` with
  `CHECK (viewing_fee_kes IS NULL OR viewing_fee_kes >= 0)`. Additive and
  replayable; mirrored in `src/db/bootstrap.ts` (savepoint-guarded) and
  `src/db/schema.ts`.
* **Create/edit payloads** — `viewingFeeKes` is optional on
  `POST/PATCH /api/marketplace/listings` *and* `/api/scout/listings`. `""`/`null`
  means "no fixed figure" (stored `NULL`); a negative, fractional or non-numeric
  value answers **422** `{ code: "VIEWING_FEE_INVALID", field: "viewingFeeKes" }`
  with a field-level message. PATCH treats an omitted key as "keep the stored
  amount" and an explicit `null` as "clear it".
* **Public feed DTO** (`GET /api/public/listings`, `…/listings/{code}`) adds
  `viewingFeeKes: number | null` and `landmark: string` ("near Tamasha") derived
  from the public caption. Nothing agent-private (`scoutAccessCodeHash`,
  `trustedBypass`, `idOrBrsRef`) is ever included.
* **Display** — every public listing states the fee next to Call / WhatsApp:
  `Viewing fee charges apply: KES 500` when set, plain
  `Viewing fee charges apply` when blank. The location renders as
  `1-Bedroom · Kisumu Road (near Tamasha)`
  (`src/lib/marketplace/location.ts`, mirrored in `www-site/houses/index.html`).
* **Form copy** — `src/lib/marketplace/listing-copy.ts` holds the Scout Portal
  and Agent Workspace captions: title placeholder
  "e.g., 1 bedroom to let along Kisumu Road near Tamasha", landmark placeholder
  "e.g., near Tamasha or Ndupawa (do not enter exact plot/apartment name)", the
  "protect your viewing fee" helper, and "Viewing Fee (KES — Optional)".

### Anti-Scam Audit Gate and locations

* A Uasin Gishu estate/road **plus an approximate landmark** is a *complete*
  location: "1 bedroom to let along Kisumu Road near Tamasha", "near Ndupawa",
  "near Unit Homes", "near Kona Junction" all pass without an exact plot,
  building or apartment name.
* Vague city-only strings ("Eldoret" with no estate/landmark) now raise
  `vague_location` (review; bypassable by a trusted verified scout), and
  out-of-county / multi-county / different-canonical-estate locations keep their
  existing review flags.
* `viewing_fee_kes` is **never** added to `monthly_rent_kes` when the rent bands
  are checked, so a KES 500 viewing fee cannot push a normal listing into a
  `price_outlier`/`price_too_low` review.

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

1. In Meta → WhatsApp → Configuration set the callback URL to `https://portal.ambuanestrealty.co.ke/api/webhooks/whatsapp` and the verify token to `WHATSAPP_VERIFY_TOKEN` (aliases and normalisation: [whatsapp-verify.md](whatsapp-verify.md)). Subscribe to `messages`.
2. `WHATSAPP_APP_SECRET` **must** be set — the route answers `503` without it and `401` on a bad `X-Hub-Signature-256`.
3. Every `messages[].id` is inserted into `whatsapp_inbound_log` with `ON CONFLICT DO NOTHING`; a retry/replay is ACKed with `200` and never answered twice.
4. The reply is sent after the `200` is flushed (`after()`), via `WHATSAPP_PHONE_NUMBER_ID` + `WHATSAPP_CLOUD_ACCESS_TOKEN`. This adapter is deliberately platform-owned and is only for house-match replies; Scout OTPs and other agency messages use the agency-scoped WhatsApp sender instead, so a verification secret never falls back to this platform number.

Understood phrases: `bedsitter`, `1br / one bedroom / 1 bed`, `2br / two bedroom`, `3br / three bedroom`, `shop / duka / stall`; estates Pioneer, Langas, Kapsoya, Racecourse, West Indies, Annex, Elgon View, Kisumu Road, Kimumu, Kahoya, Action, Town/CBD (+ aliases like `cbd`, `westy`, `kisumu rd`); budgets `10k`, `15,000`, `ksh 12000`, `under 20000`, `20000/=`; listing codes `ANR-ELD-007` → availability answer.

Reply = top 3 available houses (title, unit, estate, rent, deposit, verified agent, last-confirmed, `https://www.ambuanestrealty.co.ke/houses?code=…`) + the filtered search URL (`/houses?type=…&area=…&max_rent=…`). No match → link to post a House Request (`/houses?…#request`) and the lead is saved automatically.

## Tests

```bash
npm run test:marketplace   # DDL idempotency, publishing block, ownership, filters, parser, HMAC, replay protection, R2 presign vector, CORS, TikTok parsing and short links, media planner, agent key, CSP, /houses metadata
npm run test:tiktok-import # TikTok → MP4 import: extractor payload shapes, host allowlist, MP4/Content-Type/size guards, storage upload, typed failures, import-aware media planner, both forms + routes wired, native-player precedence
npm run test:scout         # Scout Portal + Anti-Scam gate: viewing fee (null/500/422), public feed notices, approximate Eldoret locations, patch↔bundle sync
npm run check:ddl          # repository-wide DDL guard (includes 0020, 0021, 0022 and 0023)
```
