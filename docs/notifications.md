# Multi-channel notifications — FCM push + WhatsApp broadcasts

Architecture and environment variables for the notification layer added in
migration `0031`.

## Channels

| Channel | Transport | Registry | Used for |
| --- | --- | --- | --- |
| FCM push (web PWA) | Firebase Cloud Messaging | `push_subscriptions` (role, token, areas, promo flag) | Admin alerts, go-live alerts, campaigns |
| FCM push (Android APK) | Same FCM token via the WebView bridge (`window.AmbuaNestAndroid.getFcmToken()`) | `push_subscriptions` (`platform = 'android'`) | Same payloads as web |
| WhatsApp (transactional) | Meta Cloud API via `dispatchWhatsApp` | `whatsapp_messages` delivery log | Viewing follow-ups, notices |
| WhatsApp (promotional) | Meta Cloud API templates / free text | `whatsapp_subscribers` (opt-in) | Broadcast & Campaigns panel |

The older VAPID web-push table (`agent_push_subscriptions`) for scout
viewing-booking alerts is untouched and separate by design.

## Trigger points

- **New scout registration** (`POST /api/scout/register`) → FCM push to every
  `role = 'admin'` device (Beavon's console).
- **New viewing booking** (`POST /api/public/viewing-bookings`) → FCM push to
  admins, in addition to the existing scout web-push + hook chain.
- **Listing goes live** (create, update, admin moderation, agent verification)
  → when a bedsitter / studio / 1–5BR / own-compound / commercial-shop listing
  makes the public transition (same predicate as the house-alert queue):
  FCM push to matching `scout`/`tenant` devices + WhatsApp to opted-in
  subscribers matching area + unit tags. **Single rooms never qualify.**
- **STOP / UNSUBSCRIBE WhatsApp reply** → immediately sets
  `promo_opt_in = false`, stamps `opted_out_at` and records the platform-wide
  opt-out, then replies with a transactional confirmation only.

## Environment variables

### Firebase Cloud Messaging (server, secret)

| Variable | Meaning |
| --- | --- |
| `FIREBASE_PROJECT_ID` | Firebase project id (e.g. `ambua-nest-realty`). |
| `FIREBASE_CLIENT_EMAIL` | Service-account email (`firebase-adminsdk-…@….iam.gserviceaccount.com`). |
| `FIREBASE_PRIVATE_KEY` | Service-account PEM key. `\n` escapes are converted to real newlines. |

Without these, every FCM helper degrades to `unconfigured` and the app keeps
working (alerts are best-effort and never fail their triggering request).

### Firebase web config (public, safe to expose)

| Variable | Meaning |
| --- | --- |
| `NEXT_PUBLIC_FIREBASE_API_KEY` | Web app API key (identifier, not a secret). |
| `NEXT_PUBLIC_FIREBASE_PROJECT_ID` | Same project id as above. |
| `NEXT_PUBLIC_FIREBASE_MESSAGING_SENDER_ID` | Project number from Firebase console → Cloud Messaging. |
| `NEXT_PUBLIC_FIREBASE_APP_ID` | Web app id (`1:…:web:…`). |
| `NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN` | Optional; defaults to `<project>.firebaseapp.com`. |
| `NEXT_PUBLIC_FIREBASE_VAPID_KEY` | Optional; the web push certificate's public key (recommended). |

### Meta WhatsApp Cloud API (already used by the platform)

| Variable | Meaning |
| --- | --- |
| `WHATSAPP_CLOUD_ACCESS_TOKEN` (or `WHATSAPP_TOKEN`) | System-user token for the Cloud API. |
| `WHATSAPP_PHONE_NUMBER_ID` (or `WHATSAPP_BUSINESS_PHONE_NUMBER_ID`) | The sending WABA phone number id. |
| `WHATSAPP_API_VERSION` (or `META_GRAPH_API_VERSION`) | Graph version; defaults to `v21.0`. |

Agency consoles (`/settings/whatsapp`) can instead connect their own WABA per
agency; the platform owner's workspace falls back to the deployment token.

## Guardrails (enforced in code and re-checked in tests)

1. No outbound notification, WhatsApp template or opt-in prompt ever contains
   the M-Pesa Till `9597373`, Beavon Atambo's payment credentials, or
   viewing-fee text — `notificationCopyViolations` rejects such copy with
   HTTP 400 before anything is sent.
2. Single rooms are excluded everywhere: preference validation rejects them
   (`SINGLE_ROOM_NOT_SUPPORTED`), listings never derive a single-room tag, and
   go-live/campaign matching can therefore never match one.
3. `0722712935` (Ambua Nest Realty desk) is appended to every promotional
   body and used in every opt-out confirmation.

## Data model

`push_subscriptions`: one row per FCM token (unique), with `user_id`, `role`
(admin|scout|tenant), `platform` (web|android), `preferred_areas` text[],
`promo_opt_in`, timestamps.

`whatsapp_subscribers`: one row per canonical 254… phone (unique), with
`name`, `role`, `preferred_areas` text[], `unit_types` text[] (canonical
categories), `promo_opt_in`, `opted_out_at`, timestamps.

Schema lives in three synchronized places (see `drizzle/README.md`):
`drizzle/0031_push_whatsapp_notifications.sql`, `src/db/schema.ts`
(`pushSubscriptions`, `whatsappSubscribers`) and `src/db/notification-ddl.ts`
(mirrored into the startup bootstrap + `ensureNotificationSchema` lazy repair).
`BOOTSTRAP_VERSION` is bumped on schema change.
