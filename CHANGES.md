# Ambua Nest Realty — Update Summary (2027-01-01, Scout Client Requests board fix)

## "Could not load client requests. The request failed. Try again." on the Scout Portal

Verified field scouts (e.g. Calvin Kyaye, `@eldoret_home_link`) saw a generic
board error because `GET /api/house-requests` scoped their read with
`sql\`${houseRequests.area} = ANY(${scoutAreas})\``. Drizzle renders a raw JS
array inside a `sql` template as a parenthesised expression list
(`ANY(($1, $2))`), which PostgreSQL rejects with SQLSTATE 42883
("op ANY/ALL (array) requires array on right side"). The unhandled exception
became a non-JSON 500, so `api()` fell back to "The request failed. Try again."
Platform admins bypass that scoping branch, which is why only scouts were hit.

### Modified files
| File | Description |
|------|-------------|
| `src/lib/marketplace/house-request-board.ts` | New pure helpers: `scoutOperatingAreas`, `scoutAreaCondition` (`inArray` + scalar-vs-`text[]` predicates, never `ANY(($…))`), `canViewClientRequests`, and metadata-only `boardFailureReason` (SQLSTATE / error name only). |
| `src/app/api/house-requests/route.ts` | Uses the valid scoping predicate; resolves the agent strictly within `actor.agencyId` via `resolveMarketplaceActor` (one lookup instead of two); wraps the read in `withHouseAlertDatabaseReady` and a structured JSON 500 handler; logs HTTP status, code and metadata-only reason for every non-200; returns a clean `{ requests: [] }` / `{ count: 0 }` for 0 open requests. |
| `src/components/marketplace/ClientRequestsTab.tsx` | Logs status/code/redacted failure reason (metadata only) on non-200 board responses; separates action errors from board-load errors so they never show "Could not load client requests."; keeps `[]` on a 200 as the empty state. |
| `src/components/scout/ScoutPortal.tsx` | Metadata-only status/reason log on a non-200 open-request count response. |
| `scripts/test-client-requests-board.ts`, `package.json` | Regression tests for valid PostgreSQL scoping, verified-scout/agencyId authorization, metadata-only failure reasons and empty-state rendering; wired into `test:scout`. |

### Verification
* `npm run typecheck`, `npm run lint` (0 errors), `npm run test:assistant-tools`, `npm run test:whatsapp-verify`, `DATABASE_URL=… npm run build` — passed.
* `npm run test:scout`, `npm run test:house-alerts`, `npm run test:houses-update` — new and related tests passed (one pre-existing `test-scout-portal.ts` trading-name guard failure from PR #108 remains unrelated).

### Guardrails kept
* Phone number ID `1021243117745395`, Graph API `v21.0`, account ID `2869246040244073`, `NODE_OPTIONS="--max-old-space-size=384"` and DB bootstrap are unchanged.
* No cross-agency widening: profile lookup stays bound to `actor.agencyId`; suspended/pending/flagged scouts still get 403; no phone numbers or PII are logged.

# Ambua Nest Realty — Update Summary (2027-01-01, PR #106 WhatsApp follow-ups)

## Tenant-safe retries, receipts, Scout OTP and send telemetry

This is the follow-up to PR #106's template-sync `#100` fix. It keeps the
platform phone number id `1021243117745395`, Graph API `v21.0`, stored account
id `2869246040244073`, Render memory flag and database bootstrap unchanged.

### Modified files
| File | Description |
|------|-------------|
| `src/lib/whatsapp-queue.ts` | Adds a bounded, agency-scoped queue processor with atomic `queued → sending` claims, a five-attempt retry ceiling and idempotent settlement. `requeueFailed()` now re-checks row state during the update, and `reapStuckSending()` still recovers abandoned `sending` rows to `failed`. |
| `src/app/api/whatsapp/queue/route.ts` | The `requeue_failed` action now runs the retry processor before returning the refreshed queue and delivery counts. |
| `src/components/WhatsAppSettingsSection.tsx` | “Retry failed” refreshes the queue after the worker run and announces the result to the operator. |
| `src/lib/whatsapp-send.ts` | Retry callers can settle an existing queue row instead of creating a duplicate. Successful text and template sends emit log-safe telemetry containing only `tokenSource`, `phoneNumberId`, `fingerprint`, `length` and `shape`; text senders also support a redacted preview for one-time codes. |
| `src/lib/whatsapp-receipt.ts` | Receipt delivery resolves credentials with the payment/plot agency id instead of reading raw deployment tokens, and no longer falls back to the first agency row. |
| `src/lib/marketplace/scout-auth.ts` | Scout OTP free-text fallback now uses `sendWhatsAppText({ agencyId })`; template OTP sends are also marked as `otp` for sandbox protection, log previews are redacted, and one-time codes are not persisted as retryable queue payloads. |
| `src/lib/marketplace/whatsapp-reply.ts` | Documents the platform-only marketplace auto-matcher adapter and explicitly excludes it from tenant OTP/receipt flows. |
| `docs/video-marketplace.md` | Clarifies that the platform auto-matcher adapter is separate from agency-scoped Scout OTP delivery. |
| `scripts/test-whatsapp-multitenant.ts` | Updates the receipt wiring assertion and adds guards for tenant-scoped Scout OTP delivery. |

### Verification
* `npm run typecheck` — passed.
* `npm run lint` — 0 errors (the repository's existing warnings remain).
* `npm run test:assistant-tools` — 73/73 passed.
* `npm run test:whatsapp-verify` — 11/11 passed.
* `DATABASE_URL=… npm run build` — passed.

### Guardrails kept
* No agency can borrow another agency's token or the platform number. The
  platform auto-matcher remains a separate, documented platform-owned flow.
* No raw access token is logged; success telemetry uses only the allowlisted
  credential metadata above.
* `render.yaml`, `src/db/bootstrap.ts` and `BOOTSTRAP_VERSION` are untouched.

# Ambua Nest Realty — Update Summary (2027-01-01, WhatsApp template sync `#100` fallback)

## "Sync from WABA" no longer hard-fails when the stored account id cannot list templates

Meta returned `HTTP 400 · code 100 (#100) Tried accessing nonexisting field
(message_templates)` for `GET /v21.0/2869246040244073/message_templates`. The
stored account id is not a WhatsApp Business Account node that exposes
`message_templates` — a configuration problem, not a delivery failure. The phone
number id `1021243117745395` and the stored encrypted access token still send
messages and receive webhooks.

### Modified files
| File | Description |
|------|-------------|
| `src/lib/whatsapp-templates.ts` | A Graph `(#100)` "nonexisting field (message_templates)" error is now a non-blocking outcome: `status: "templates_unavailable_for_account_id"`, `syncedCount: 0`, and an operator warning. The exact Meta payload is logged server-side (only the token fingerprint is token-derived), and the manually configured names `scout_login_otp` / `viewing_booking_alert` are preserved in `whatsapp_templates` — existing rows are never overwritten. |
| `src/app/api/whatsapp/settings/route.ts` | `sync_templates` returns HTTP 200 for the non-blocking outcome instead of the hard 400 error banner; every other Graph failure keeps the 400 behaviour. |
| `src/components/WhatsAppSettingsSection.tsx` | The outcome renders as an amber warning, never the rose error banner. |
| `scripts/test-whatsapp-multitenant.ts` | Regression test for the `#100` fallback contract. |

### Guardrails kept
* Save connection, outbound sending and webhook routing still use the phone
  number id and the stored encrypted token; no credential source changed.
* Render memory flags (`--max-old-space-size=384`) and DB bootstrap behaviour
  are untouched.

# Ambua Nest Realty — Update Summary (2027-01-01, WhatsApp "Sync from WABA" fix)

## "Sync from WABA" no longer fails with "Invalid OAuth access token - Cannot parse access token"

Root causes, all in the template-sync path:

* **Doubled auth header.** A token pasted with a `Bearer ` prefix, quotes or
  whitespace was stored and sent as `Authorization: Bearer Bearer EAAB…`.
* **Stale WABA.** The WABA id came from the legacy `whatsapp_connections` row
  even when the connected channel (`agency_whatsapp_channels`) supplied the token.
* **Version handling.** The Graph version was interpolated into the URL unchecked.
* **Opaque errors.** Only `error.message` was surfaced; the HTTP status, Meta
  error code and `fbtrace_id` were dropped.

### Modified files
| File | Description |
|------|-------------|
| `src/lib/whatsapp-access-token.ts` | New: `normalizeAccessToken()` (NFKC, invisible spaces, quotes, any `Bearer ` prefix, embedded whitespace), `accessTokenFingerprint()` (log-safe), `normalizeGraphApiVersion()` (accepts `21.0` / URL forms, otherwise falls back). |
| `src/lib/whatsapp-connection.ts` | Resolver normalizes the token and version on every source and returns `wabaId` from the same source as the token (channel first). `saveConnection()` normalizes token and version before encrypting. |
| `src/lib/whatsapp-channels.ts` | Channel token is normalized before `encryptChannelToken`. |
| `src/lib/whatsapp-send.ts` | `getWhatsAppCloudConfig()` uses the same normalizers, so Cloud sends cannot get a doubled header either. |
| `src/lib/whatsapp-templates.ts` | `syncTemplates()` uses the resolver's WABA id (no legacy read), sends the normalized token, and on a Graph error returns HTTP status, Meta code and `fbtrace_id` via `describeGraphFailure()`, logging the full Meta payload (never the token, only its fingerprint). A failed sync does no DB writes, so the connection status, `lastError` and the connected banner stay untouched. |
| `scripts/test-whatsapp-multitenant.ts` | 4 new tests: token and version normalization, WABA source pairing, read-only failure path, save-path normalization. |

### Guardrails kept
* No cross-agency fallback: the WABA is never taken from a different credential source.
* Tokens are still encrypted at rest; the fingerprint is the only token-derived value logged.

# Ambua Nest Realty — Update Summary (2026-12-31, Gemini model hotfix)

## `/api/assistant` no longer falls back: retired Gemini model replaced

Render logs showed why the desk answered "Sorry, something went wrong on my
side" on every turn:

```
Error [ApiError]: {"error":{"code":404,"message":"This model
models/gemini-2.5-flash is no longer available to new users. Please update your
code to use models/gemini-3.5-flash-lite for the latest features and
improvements.","status":"NOT_FOUND"}}
```

`gemini-2.5-flash` is retired for new API keys, so `generateContent` 404'd on
every request and the engine's fallback bubble was all a user ever saw. The desk
now runs on `gemini-3.5-flash-lite`, and a retirement can never take the widget
down again.

### Modified files
| File | Description |
|------|-------------|
| `src/lib/assistant/engine.ts` | `DEFAULT_ASSISTANT_MODEL = "gemini-3.5-flash-lite"`; model = `process.env.GEMINI_MODEL` → `ASSISTANT_MODEL` (legacy) → default. New `ASSISTANT_MODEL_FALLBACKS` chain (`gemini-3.5-flash-lite`, `gemini-flash-latest`). `isNotFound()` reads the status from `ApiError.status`/`code` **and** from the raw `{"error":{"code":404,…, "status":"NOT_FOUND"}}` body, and a 404 is retried once on the next supported model — the successful model is then remembered, so later turns go straight to it. `thinkingConfig: { thinkingBudget: 0 }` is still Flash-only, still sent only when supported, still dropped and retried once on a 400 `INVALID_ARGUMENT`, and the model that rejected it is remembered so it is never sent again. Round 2 now reads the calls out of `candidate.content.parts` and pushes that **exact** `candidate.content` (including `thought` / `thoughtSignature` parts) back as the model turn before the `functionResponse` turn, and echoes `functionCall.id` in each response — so `lookup_agent_portfolio_report` / `lookup_tenant_invoice` complete on the first try. `resetAssistantModelState()` + `setAssistantModelClientForTests()` added as test seams. |
| `src/app/api/assistant/route.ts` | Documented that the model is resolved by the engine (nothing in the route may pin a model name). |
| `src/app/api/whatsapp/ai/route.ts` | Simulator shares `runAssistantTurn`, so it inherits `GEMINI_MODEL` + both retries (documented in place, no second hard-coded model). `GET` now returns `assistantModel` so an operator can confirm the live model from the simulator diagnostics. |
| `scripts/test-assistant-branding.ts` | Model-name assertion updated; new guards for the env override/default, the 404 → fallback-model path, and the verbatim round-2 echo. |
| `scripts/test-assistant-tools.ts` | Four new tests against a stub Gemini client: default/override model, 404 → live model (and the memoised switch), 400 → `thinkingConfig` dropped (and memoised), and a full round-2 tool call whose echoed model turn keeps its `thoughtSignature` and whose `functionResponse` keeps the call id. |
| `package.json` | `test:assistant-tools` defaults `DATABASE_URL` (the module graph imports `src/db`, which throws without it) so the documented command runs clean locally, exactly as it does in CI. |
| `CHANGES.md` | This entry. |

### Guardrails kept
* Model choice is data, not code: one `GEMINI_MODEL` override drives both the web widget and the WhatsApp simulator.
* No identity, scope or tool result is affected by the model swap — the role-filtered declarations and workspace-scoped executors are untouched.
* A 404 or 400 never surfaces as a hard error: worst case is still the branded, English fallback bubble with the workspace's own desk contact.

# Ambua Nest Realty — Update Summary (2026-12-31)

## Gemini desk: English-only replies + 100% multi-tenant branding

The AI desk now speaks as the workspace it is answering for. Branding (name,
desk numbers, payment instructions, rate card) is resolved server-side from the
verified `agencyId` — never from the request body — so another agency's tenants,
landlords and agents never see Ambua Nest Realty's name, viewing fees, Till
`9597373`, Paybill `247247`/`407352` or desk numbers. Every reply, welcome
message and starter chip is now clear, natural, polite **English**, even when the
caller writes in Swahili or Sheng.

### New files
| File | Description |
|------|-------------|
| `src/lib/assistant/branding.ts` | Pure branding model: platform detection (owner flag, `isPrimary`, name/slug alias), own-contacts/own-rails resolution for external agencies (seeded platform numbers suppressed), English welcome text, English starter chips, widget header/monogram, `deskContactPhrase()`, `whatsAppHref()` |
| `src/lib/assistant/rate-card.ts` | Ambua Nest's official rate card as data + pure lookups: viewing fees (bedsitter <5,000 → 1,500; bedsitter ≥5,000 → 2,000; 1-bedroom <19,999 → 2,500; 20–29,999 → 3,000; 30–39,999 → 4,500; 40–49,999 → 6,000; 50–69,999 → 7,500) and custom house-hunting tiers with commitment/balance splits, plus the rendered prompt block |
| `src/lib/assistant/prompt.ts` | The system instruction (pure): English-only tone rules, data/tool rules, workspace details, Ambua Nest-only rate card + payment channels + policies, and a brand-isolation block for every other agency |
| `src/lib/assistant/branding-server.ts` | Loads branding by server-resolved `agencyId` (60s per-agency cache, column-projected query) and resolves it per channel: inbound WhatsApp workspace → portal token → OTP session → `/dashboard` session → public site. Portal/webhook paths fail closed instead of falling back to the platform brand |
| `src/app/api/assistant/branding/route.ts` | `GET` presentation-only branding for the floating widget (name, header, monogram, welcome, English chips, desk phone, WhatsApp URL) |
| `scripts/test-assistant-branding.ts` | 16 tests: platform branding + rails + full rate card in the prompt, another agency's prompt free of every platform marker / rate / rail, seeded-number suppression, English-only guard on welcome/chips/rate card, every rate-card boundary, and wiring checks (thinking off, no self-fetch, branding on both chat routes) |

### Modified files
| File | Description |
|------|-------------|
| `src/lib/assistant/engine.ts` | Takes `branding` per turn and builds the system instruction from it; all fallback/timeout/tool-budget replies are English and use the workspace's own desk contact (no hard-coded platform number); keeps `thinkingBudget: 0`, the 15s deadline and `gemini-2.5-flash` |
| `src/lib/assistant/tools.ts` | Receives branding so `send_agent_report_whatsapp` can never deliver a workspace's portfolio to the seeded platform number; neutral example phone in the tenant-lookup declaration |
| `src/lib/assistant/otp.ts` | Security text is prefixed with the caller's workspace name instead of "Ambua Nest" |
| `src/app/api/assistant/route.ts` | Resolves branding from the verified identity, passes it to the turn, returns presentation hints; all OTP/verify/capacity messages rewritten in English with the workspace's own desk contact |
| `src/app/api/whatsapp/ai/route.ts` | Simulator turns are branded from the routed workspace (`identity.agencyId`) |
| `src/components/PortalAiAssistant.tsx` | English welcome + chips (`Available bedsitters in Eldoret`, `Send my rent invoice`, `How are my plots doing this month?`), server-resolved header/monogram/WhatsApp link, and it stays hidden on `/portal/*` + `/dashboard` until the server confirms the agency (no wrong-brand flash) |
| `src/lib/platform-contact.ts` | `isPlatformPhone()` now normalises every spelling (`0722712935`, `+254 722 712 935`, `254-722-712935`, …) and the desk lines are in the suppression set |
| `scripts/test-scout-portal.ts` | Trading-name guard allows the assistant's inquiry-recognition alias |
| `package.json`, `.github/workflows/security.yml` | New `npm run test:assistant-branding`, run in CI |

### Guardrails kept
* No `agencyId` / `workspaceId` / `role` / `tenantId` ever comes from the model or the request body.
* Unverified visitors still get no financial tool at all; the six tools stay role-scoped and workspace-scoped.
* The live marketplace feed is only pitched inside the Ambua Nest workspace — another agency's desk is told not to quote it.
* Rate card, Till `9597373`, Paybill `247247`/`407352` and the `portal.ambuanestrealty.co.ke` link are rendered for Ambua Nest Realty only.
* Speed: no HTTP self-fetch (listings read PostgreSQL directly), `thinkingBudget: 0`, branding cached per agency for 60s, dashboard sessions auto-verified.

---

# Ambua Nest Realty — Update Summary (2026-12-27)

## TikTok link → native MP4 import (New Video Listing form, `/scout`, agent workspace)

Pasting a TikTok link now imports the **clean, watermark-free MP4** into our own
object storage and attaches it to the listing as the native walkthrough, so the
public feed plays our player instead of a TikTok iframe. "Publish listing"
succeeds immediately — no more `Video-first: upload a walkthrough video` error
after a TikTok import.

### New files
| File | Description |
|------|-------------|
| `src/lib/marketplace/tiktok-import.ts` | Server-side engine: resolve `tiktok.com` / `vm.tiktok.com` / `vt.tiktok.com`, ask `TIKTOK_EXTRACTOR_API_URL` (default TikWM) for the clean `play`/`hdplay` stream + cover, enforce https-only + host allowlist + per-hop redirect re-validation, validate `Content-Type: video/mp4`, stream with a hard 200 MB cap, store the MP4 + cover with the same bucket/signer/key shape as `/api/marketplace/uploads/presign`, and parse the caption |
| `src/lib/marketplace/import-tiktok-server.ts` | Shared authenticated handler (scout/agent scope, rate limited, never saves a listing) |
| `src/app/api/marketplace/import-tiktok/route.ts` | `POST` — agent import endpoint |
| `src/app/api/scout/import-tiktok/route.ts` | `POST` — Scout Portal import endpoint (edge-scoped) |
| `src/lib/marketplace/tiktok-import-contract.ts` | Client-safe contract: endpoints, labels ("Auto-fill & import video", "Extracting and importing video..."), response type, fee guardrail note |
| `scripts/test-tiktok-import.ts` | 24 tests: extractor shapes, watermarked-stream refusal, slideshow/private handling, download guards, storage upload, typed failures, import-aware planner, both forms/routes wired, native-player precedence, guardrails |

### Modified files
| File | Description |
|------|-------------|
| `src/lib/marketplace/r2.ts` | New `putR2Object()` — server-side signed PUT reusing the presigned upload path (same MIME allowlist, size caps and `listings/<agentId>/…` keys) |
| `src/lib/marketplace/listing-media.ts` | New `platformImportedVideo` option: a verified imported MP4 may coexist with the canonical TikTok link (attribution + audit); manual uploads keep `MEDIA_CONFLICT`, links alone keep `VIDEO_FIRST_REQUIRED` |
| `src/lib/marketplace/listing-input.ts` | `tiktokImport` payload flag + `verifyPlatformImportedMedia()` (our bucket, the caller's namespace, existence, size, MP4 magic bytes — fails closed when storage is unset) |
| `src/app/api/marketplace/listings/route.ts` | Accepts verified imported walkthroughs (also for `scout_only`), keeps the stored cover, still rejects arbitrary R2 media and single-room listings |
| `src/app/api/marketplace/listings/[id]/route.ts` | Same import handling on edit |
| `src/components/marketplace/TikTokAutoFill.tsx` | One tap imports the MP4 (progress state, native preview, stored `videoUrl`/`coverUrl` handed to the form), never auto-fills a viewing fee |
| `src/components/marketplace/AgentWorkspace.tsx` | New Video Listing form: import endpoint wired, import progress, native `<video>` preview, submits `videoUrl` + `tiktokImport`, publish waits for the import (or a draft) |
| `src/components/scout/ScoutPortal.tsx` | Post Unit form: same import flow for scouts (import is their only R2 media path) |
| `src/lib/marketplace/caption-parser.ts` | `CAPTION_AUTOFILL_BUTTON` now aliases the import button label |
| `scripts/test-scout-portal.ts` | Updated the button-label assertion for the new import UX |
| `README.md`, `docs/video-marketplace.md` | Documented `TIKTOK_EXTRACTOR_API_URL`, the import flow, its failure codes and the storage/player guarantees |
| `package.json` | New `npm run test:tiktok-import` |

### Guardrails kept
* Single-room listings are still rejected (`validateUnitType`, DDL CHECK).
* No viewing fee is auto-populated from TikTok — `viewingFeeKes` is `null` in every import response and public cards only show an amount the scout typed.
* No M-Pesa Till `9597373` or Beavon Atambo payment details in public cards, share messages, alerts or booking flows; the agency desk line stays `0722712935`.

---

# Ambua Nest Realty — Update Summary (2026-12-26)

## Files Modified / Created

### Modified Files
| File | Description |
|------|-------------|
| `src/lib/marketplace/unit-categories.ts` | Added `5BR` category; updated labels to "X Bedroom" format; added `FEED_FILTER_CATEGORIES` array for the filter bar |
| `src/lib/marketplace/constants.ts` | Updated `UNIT_TYPE_LABELS` labels; expanded `FEED_UNIT_TYPES` to include `3br_plus` |
| `src/lib/marketplace/server.ts` | Added `CATEGORY_SEARCH_KEYWORDS` map and title/description keyword matching so listings like "3-Bedroom Own Compound at Marura" match both "3 Bedroom" and "Own Compound" filters |
| `src/lib/marketplace/move-in-services.ts` | Added verified Cleaning partner seed (`movein-eld-cleaning-verified`); updated seed schema to include `phone` and `verified` fields |
| `src/components/marketplace/HouseFeed.tsx` | Replaced type-based filter chips with category-based chips (All, Bedsitter, 1–5 Bedroom, Own Compound, Commercial Shop); sends `category` query param; added commitment fee notice in inquiry sheet; added rating badges + modal on listing cards |
| `src/components/marketplace/MoveInServices.tsx` | Replaced empty-state with data-driven partners array + localStorage fallback + seed data; added rating badges + modal on partner cards; added JSON import helper in admin view; kept no-commission disclosure and separated partner contacts from agency desk line |
| `www-site/houses/index.html` | Updated filter bar to category-based chips; added Move-In & Setup section with seed data; added rating badges + modal for listings and partners; added commitment fee notice in inquiry sheet |

### New Files
| File | Description |
|------|-------------|
| `src/lib/marketplace/ratings.ts` | Rating/review helper module — localStorage + backend API persistence, duplicate-submission guard via phone hash |
| `src/components/marketplace/RatingModal.tsx` | Reusable `RatingModal` + `RatingBadge` components for listings and partners |
| `src/app/api/public/ratings/route.ts` | `GET/POST /api/public/ratings` — listing ratings endpoint with rate limiting and duplicate guard |
| `src/app/api/public/ratings/partners/route.ts` | `GET/POST /api/public/ratings/partners` — partner ratings endpoint |

---

## Data Schemas

### Listing Schema (public feed)
```typescript
interface PublicListing {
  id: string;
  listingCode: string;          // "ANR-ELD-001" … "ANR-ELD-999999"
  title: string;
  description: string;
  unitType: string;             // Legacy: "bedsitter"|"1br"|"2br"|"3br_plus"|"commercial_shop"
  unitCategory: string;         // Canonical: "BEDSITTER"|"STUDIO"|"1BR"|"2BR"|"3BR"|"4BR"|"5BR"|"OWN_COMPOUND"|"SHOP"|"OTHER"
  eldoretArea: string;          // e.g. "Marura", "Langas", "Pioneer"
  monthlyRentKes: number;
  depositKes: number;
  viewingFeeKes: number | null; // e.g. 2500 for ANR-ELD-001
  managedBy: "AGENT" | "LANDLORD";
  videoUrl: string;
  thumbnailUrl: string;
  availabilityStatus: "available" | "reserved" | "taken";
  agent: { id, name, agencyName, phone, whatsappPhone, ratingAvg, reviewCount, ... };
  // ... additional fields
}
```

### Move-In Partner Schema
```typescript
interface MoveInServiceItem {
  id: string;                   // e.g. "movein-eld-cleaning-verified"
  name: string;                 // e.g. "Eldoret Deep Clean Services"
  category: MoveInCategory;     // "MOVERS"|"CLEANING"|"GAS_WATER"|"PEST_CONTROL"|"WIFI_CCTV"
  phone: string;                // "0700000000" (partner's own line, separate from agency 0722712935)
  areaCoverage: string;         // e.g. "Langas, Pioneer, Kapsoya, Elgon View, Town/CBD, Racecourse"
  pricingNote: string;          // e.g. "Deep-clean package from KES 3,500 (bedsitter)"
  verified: boolean;            // true = appears in public directory
  active: boolean;              // true = visible; false = hidden by admin
}
```

### Rating Summary Schema
```typescript
interface RatingSummary {
  ratingAvg: number;            // 0.0–5.0 (only displayed when ratingCount > 0)
  ratingCount: number;          // 0 = "No ratings yet" (never fabricated)
  reviews: Array<{
    rating: number;             // 1–5
    comment: string;
    reviewerName: string;
    createdAt: string;          // ISO 8601
  }>;
}
```

### Rating Submission
```typescript
interface SubmitRatingInput {
  itemId: string;               // listingCode or partner id
  itemType: "listing" | "partner";
  rating: number;               // 1–5
  comment: string;
  reviewerName: string;
  phoneHash: string;            // djb2 hash of phone (never raw number stored)
  apiBase?: string;
}
```

---

## Filter Bar Categories

The houses filter bar now uses these categories (no single-room option):

| Chip Label | Canonical Value | Matches |
|------------|----------------|---------|
| All | (empty) | Everything |
| Bedsitter | `BEDSITTER` | `unitCategory = 'BEDSITTER'` or title/description contains "bedsitter" |
| 1 Bedroom | `1BR` | `unitCategory = '1BR'` |
| 2 Bedroom | `2BR` | `unitCategory = '2BR'` |
| 3 Bedroom | `3BR` | `unitCategory = '3BR'` or title/description contains "3 bedroom" |
| 4 Bedroom | `4BR` | `unitCategory = '4BR'` or title/description contains "4 bedroom" |
| 5 Bedroom | `5BR` | `unitCategory = '5BR'` or title/description contains "5 bedroom" |
| Own Compound | `OWN_COMPOUND` | `unitCategory = 'OWN_COMPOUND'` or title/description contains "own compound"/"compound"/"bungalow"/"standalone" |
| Commercial Shop | `SHOP` | `unitCategory = 'SHOP'` or title/description contains "shop"/"commercial"/"stall"/"duka" |

**Tag matching**: A listing like ANR-ELD-004 ("3-Bedroom Own Compound at Marura") with stored `unitCategory = '3BR'` will match both "3 Bedroom" (exact category match) and "Own Compound" (title/description keyword match containing "own compound").

---

## Build & Deploy Check

```
✅ TypeScript compilation — clean (0 errors)
✅ ESLint — clean (0 errors, 0 warnings)
✅ Next.js production build — successful
✅ GitHub Pages static site (www-site/houses/index.html) — updated
✅ Portal /houses route — dynamic, server-rendered
✅ API routes — GET/POST /api/public/ratings and /api/public/ratings/partners
```

### Deployment paths:
- **Portal** (`portal.ambuanestrealty.co.ke/houses`): Next.js server-rendered, uses the DB-backed API
- **GitHub Pages** (`www.ambuanestrealty.co.ke/houses/`): Static HTML with JS that calls the portal API (CORS-enabled), with localStorage fallback for offline/portal-down scenarios

---

## 2026-12-27 — Mobile rating-badge overflow fix (/houses)

**Bug:** On mobile, `<button class="rating-badge empty">No ratings yet</button>` rendered as a tall
vertical white pill stretching from the top-right behind **Filters** down through the badge itself.

**Root cause:** The unrated badge's modifier class `empty` collided with the generic
`.empty { height:100dvh; flex-direction:column; padding:0 32px; scroll-snap-align:start; … }`
feed-placeholder rule in `www-site/houses/index.html`. The badge inherited `height:100dvh`
(and the other box properties) because `.rating-badge` did not pin them.

**Fix (`www-site/houses/index.html`):** `.rating-badge` is now a fully pinned compact inline pill —
`display:inline-flex; flex-direction:row; align-items:center; height:auto; width:auto;
min-height:0; min-width:0; position:static; flex:0 0 auto; overflow:hidden; white-space:nowrap;
border-radius:999px; padding:2px 8px; scroll-snap-align:none;` — and `.rating-badge.empty`
(higher specificity) re-pins `height/width/padding` so the collision can never resurface.
The badge now sits inline beside **New hunter** with zero vertical overflow (covers listing
strips and Move-In partner cards alike).

**Also:** `www-site/sw.js` cache bumped `anr-www-v6` → `anr-www-v7` (stale app-shell bust);
`www-site/ambuanestrealty-site.patch` regenerated so its post-image blob (`d7c6106`) matches the
bundled `houses/index.html` byte-for-byte.

**Verification:**
```
✅ npm run verify:github-pages — all checks pass
✅ npm run typecheck — clean
✅ npm run build — successful (with build-time DATABASE_URL placeholder)
```

**Preserved:** readable filter chips (All, Bedsitter, 1–5 Bedroom, Own Compound, Commercial Shop),
single rooms excluded, desk line 0722 712 935 intact, Till 9597373 still redacted from public
listings/alerts via `publicText()`.

---

## 2026-12-29 — Multi-agency three-party repair routing & vendor dispatch (migration 0032)

**Feature:** every agency (workspace) can now mix two independent money flows — *rent
collection flow* (`direct_to_landlord` | `agency_collected`) and *service provider
payment* (`landlord_direct` | `deduct_from_remittance` | `agency_advance`) — with
workspace defaults and nullable per-property overrides that can be changed at any
time. Repair tickets now fan out to the agency desk **and** the landlord, and
dispatch an assigned fundi automatically under the property's limit.

- **Schema (additive, idempotent, savepoint-guarded):** `agencies` gains
  `default_rent_collection_mode`, `default_repair_settlement_mode`,
  `auto_approve_repair_limit_kes`; `plots` gains `rent_collection_mode`,
  `repair_settlement_mode`, `auto_approve_repair_limit_kes`, `default_vendor_id`,
  `auto_dispatch_assigned_vendor`; new `vendors` table; `maintenance_requests`
  gains `vendor_id`, `estimated_cost_kes`, `actual_cost_kes`, `agent_notified_at`,
  `landlord_notified_at`, `vendor_dispatched_at`, `landlord_approval_status`,
  `settlement_mode`.
- **Routing:** `effectiveRepairRules()` resolves override ?? default; fundi lookup
  prefers the landlord's own fundi, then the property's `default_vendor_id`, then
  an agency fundi by trade. Auto-dispatch only when a fundi exists, auto-dispatch
  is on and the estimate is within the effective limit.
- **Landlord actions:** "Approve Agency Fundi" / "I Will Send My Own Fundi" in the
  landlord portal, mirrored into the existing `pending_landlord_approval`
  submission envelope so both screens agree.
- **Statements:** `landlord_direct` repairs are information only (no deduction, no
  commission change); `deduct_from_remittance` reduces the net payout;
  `agency_advance` is reimbursable beside commission. Totals come from
  `netPayableAfterRepairs` / `claimAfterRepairs`.
- **UI:** Settings → Repair routing card, Plot modal routing fields, new **Repairs
  & Fundis** tab (ticket console + fundi directory).
- **Untouched:** M-Pesa Till 9597373, 5%–6% commission, viewing/commitment fee and
  receipt logic. Single rooms still excluded; brand + desk line 0722712935 intact.

**Docs:** `docs/vendor-dispatch.md`, `drizzle/0032_vendor_dispatch.sql`.

**Verification:**
```
✅ npx tsc --noEmit
✅ npm run lint (0 errors)
✅ npm run check:ddl
```

---

## 2026-12-29 — Split Rent vs Penalty/Agency payment rails, web-push config and Founder & Agency Profile (migration 0033)

**Feature:** rent and penalties/fees now have independent, configurable M-Pesa
destinations per workspace and per property, the WhatsApp AI can no longer print
a blank Paybill and answers in English or Swahili, the web-push config exposes
`vapidKey`, and the public landing/houses pages carry an editable "About Ambua
Nest Realty & Meet the Founder" section.

- **Schema (additive, idempotent, savepoint-guarded):** `agencies` gains
  `rent_paybill`, `rent_till`, `rent_account_name`, `penalty_till`,
  `penalty_paybill`, `penalty_account_name`, `founder_name`, `founder_title`,
  `founder_bio`, `founder_photo_url`, `city_county`, `social_links` (JSONB);
  `plots` gains the six rail columns as `''`-means-inherit overrides. One-time
  seeds (`schema_meta` markers): rent Paybill **100400** · Account **benom** on
  Ambua's direct-to-landlord plots, penalties to Till **9597373** (Beavon
  Atambo), and the founder profile.
- **Resolution:** `src/lib/split-rails.ts` — rent = property override → landlord
  rail → workspace rent rail (direct), or property receiving rail → agency
  Paybill/Till (agency-collected); penalties = property override → workspace
  penalty rail → platform Till 9597373 → agency rail. The workspace rent seed
  can never capture agency-collected rent.
- **WhatsApp AI:** guest greetings (hello / habari / mambo / alisemaje) share the
  desk 0722712935 and Till 9597373 with "rent details per verified unit";
  verified tenants asking pay / lipa / kodi / faini get the two rails clearly
  separated; the OpenAI prompt carries both rails and a never-blank rule.
- **Web push:** `GET /api/notifications/config` returns `vapidKey`, and the
  browser client falls back to it when the build-time value is absent.
- **Founder profile:** editable from `/settings/account` (CEO-only) and rendered
  on `/` (plus JSON-LD `founder`) and `/houses`; social links for Explore
  Eldoret, Just Chief KE and Eldoret House Finder are seeded and editable.
- **Untouched:** M-Pesa Till 9597373, the 5%–6% commission engine, viewing /
  commitment fees, receipts and the single-room exclusion. Brand "Ambua Nest
  Realty", desk 0722712935.

**Docs:** `docs/split-payment-rails.md`, `drizzle/0033_split_rails_founder_profile.sql`.

**Verification:**
```
✅ npx tsc --noEmit
✅ npm run lint (0 errors)
✅ npm run check:ddl
✅ next build
```

---

## 2026-12-29 — Founder portrait wiring (migration 0034)

**Feature:** Ambua Nest Realty's founder frame now shows the shipped portrait
`/images/founder-beavon-atambo.png` (from `public/images/`) on `/`, `/houses` and
the `/settings/account` founder card, with the "BA" initials kept as the fallback
whenever the URL is empty **or** the image fails to load.

- **Schema/data:** data-only, idempotent, savepoint-guarded seed
  (`src/db/founder-portrait-ddl.ts`, `drizzle/0034_founder_portrait.sql`) sets
  `founder_photo_url` for the platform owner once — a `schema_meta` marker means
  an owner who clears or replaces it later keeps their choice. No column or
  constraint is added.
- **UI:** new `FounderAvatar` client component (photo with `object-cover
  object-top`, initials on error/empty) used by `FounderProfileSection` and
  `FounderProfileCard`, which also gains a live preview and a "Use shipped
  portrait" shortcut. Still editable per workspace.
- **Untouched:** M-Pesa split rails (rent Paybill 100400 · benom; penalties Till
  9597373 · Beavon Atambo), 5%–6% commission math, desk 0722712935, viewing /
  commitment fees, receipts and the single-room exclusion.

**Verification:**
```
✅ npx tsc --noEmit
✅ npm run lint (0 errors)
✅ npm run check:ddl (36 migrations)
✅ next build
```

---

## 2026-12-29 — WhatsApp `hub.challenge` verification: one implementation

**Fix:** `GET /api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=…`
answered `403` even with `WHATSAPP_VERIFY_TOKEN` set correctly. Cause: the
handshake was re-implemented per route, each copy read a different variable and
compared with plain `===`, so formatting noise in the host's value (trailing
newline, wrapping quotes, NBSP, BOM, zero-width space, smart quotes) — or an
alias variable name honoured by the other route only — produced a silent
mismatch. An unset variable could also surface as `403` instead of `503`.

- **`src/lib/whatsapp-verify.ts`** (new): `normalizeVerifyToken()` (Unicode
  NFKC, invisible-whitespace collapse, wrapping-quote strip, trim),
  `configuredVerifyTokens()` over `WHATSAPP_VERIFY_TOKEN`,
  `WHATSAPP_WEBHOOK_VERIFY_TOKEN`, `META_WHATSAPP_VERIFY_TOKEN`,
  `WHATSAPP_HUB_VERIFY_TOKEN`, timing-safe comparison, and
  `formatVerifyDebugLine()` — the `[WA Verify Debug]` trace that prints token
  length + truncated SHA-256 (never the token) for **both** sides. The previous
  line only printed lengths, so `platformLen=32 tokenLen=32` could not
  distinguish "same value" from "different value of the same length".
- **Status split:** no token configured ⇒ `503`; token configured but different
  ⇒ `403`; wrong `hub.mode` / missing `hub.challenge` ⇒ `403`.
- **One code path:** `/api/whatsapp/webhook`, `/api/whatsapp/webhook/[key]` and
  `/api/webhooks/whatsapp` all use the evaluator; `verifyWebhookChallenge()`
  and `agencyVerifyToken()` share the same normalisation, so the token shown in
  Settings is the one Meta must use. `hub.challenge` is echoed verbatim.
- **Tests:** `scripts/test-whatsapp-verify.ts` (`npm run test:whatsapp-verify`,
  11 cases): the exact reported request, every formatting-nuisance variant, the
  alias variables, the 403/503 split, routing-key agency tokens, and that no
  token ever appears in a log line.
- **Docs:** `docs/whatsapp-verify.md` — curl, status table, log-reading table,
  and the checked dead ends (`next.config.ts` has no rewrites, middleware does
  not gate this path, no duplicated route, no env/secret-file override).
- **Untouched:** rails, commission math, fees, receipts, single-room exclusion,
  and the `POST` webhook body/signature handling.

**Verification:**
```
✅ npm run test:whatsapp-verify   (11/11)
✅ npx tsc --noEmit
✅ npm run lint (0 errors)
✅ next build + live curl against the built server
```
