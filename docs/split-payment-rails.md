# Split payment rails & founder profile (migration 0033)

Two independent M-Pesa destinations per workspace, each overridable per property,
plus the public founder profile. Additive only: **no ledger maths, commission
(5%–6%), viewing/commitment fee, receipt or Till 9597373 behaviour changes.**

| Rail | Where the money goes | Ambua Nest Realty |
| --- | --- | --- |
| Rent rail (`rent_paybill` / `rent_till` / `rent_account_name`) | Rent, on direct-to-landlord properties | Paybill **100400** · Account **benom** |
| Penalty rail (`penalty_till` / `penalty_paybill` / `penalty_account_name`) | Late penalties, viewing & commitment fees, agency charges | Buy Goods Till **9597373** (registered under **Beavon Atambo**) |

The desk stays **0722712935**. Brand: **Ambua Nest Realty** only; single rooms
remain excluded.

## Schema

Runtime mirror: `src/db/split-rails-ddl.ts`; SQL copy:
`drizzle/0033_split_rails_founder_profile.sql`. Both run in the bootstrap
transaction and through the targeted lazy repair (`ensureSplitRailsSchema` /
`withSplitRailsDatabaseReady`), guarded by the same advisory lock.

- `agencies`: `rent_paybill`, `rent_till`, `rent_account_name`, `penalty_till`,
  `penalty_paybill`, `penalty_account_name`, `founder_name`, `founder_title`,
  `founder_bio`, `founder_photo_url`, `city_county`, `social_links` (JSONB).
- `plots`: the same six rail columns as `''`-means-inherit overrides.

Seeds are one-time (`schema_meta` markers `seed_0033_ambua_rails` /
`seed_0033_ambua_profile`), so an owner who clears a rail is never overruled on
the next boot. The plot seed applies to Ambua Nest Realty's direct-to-landlord
plots (e.g. Benedict Nyatangi's) and also fills an empty `landlord_paybill`, so
receipts and reminders print the same destination.

## Resolution order

`src/lib/split-rails.ts` (pure, client-safe):

**Rent** — property `rent_*` → (direct) landlord `landlord_paybill`/`landlord_till`
→ workspace `rent_*` → nothing. (agency-collected) property receiving rail →
agency `paybill_number`/`till_number`. The workspace `rent_*` seed therefore
never captures agency-collected rent.

**Penalties** — property `penalty_*` → workspace `penalty_*` → platform till
9597373 (platform owner only) → the agency's own Till/Paybill. Never the
landlord's rent rail.

## WhatsApp AI

`src/lib/whatsapp-ai.ts`:

- **Never blank:** every reply shows a real destination or the desk — there is no
  path that prints `Official M-Pesa Paybill: **` again. Blank legacy
  `paybillNumber` values are omitted from the model's scoped data.
- **Verified tenant** ("pay", "lipa", "rent", "kodi", "penalty", "faini",
  "account", "paybill", "till", "malipo") gets both rails, labelled *Rent* and
  *Late penalties, viewing & commitment fees, agency charges*, plus the balance
  and the 30-day / lockout policy line.
- **Unverified guest** ("hello", "habari", "mambo", "alisemaje", "sasa", "hi")
  is greeted with the desk, the agency till (Till 9597373 · Beavon Atambo) and a
  clear note that rent Paybill/Account details are confirmed per verified unit.
  Balance/statement probing is still privacy-blocked.
- The OpenAI system prompt carries the split rails in `SCOPED_DATA` and an
  explicit rule to keep them apart and never print an empty Paybill.

## UI

- **Settings → Split payment rails** (`SplitRailsCard`): workspace rent rail and
  penalty rail, with a live "how tenants will read it" preview. CEO-only
  (`edit_branding` via `PATCH /api/agency`).
- **Plot modal**: rent Paybill/Till/account name on direct plots plus a
  penalty-rail override block (`''` = inherit). CEO-only (`edit_paybill`).
- **Tenant portal view**: the M-Pesa panel now lists the penalty rail beside the
  rent destination.
- **/settings/account → About Ambua Nest Realty & Meet the Founder**
  (`FounderProfileCard`): name, title, city/county, bio, photo URL and up to six
  social accounts (TikTok / Facebook / Instagram / X / YouTube / website). The
  photo field carries a "Use shipped portrait" shortcut and a live preview.
- **Public pages**: `/` (landing, also in JSON-LD `founder`) and `/houses` render
  `FounderProfileSection` — header "About Ambua Nest Realty & Meet the Founder",
  the bio, city, desk, penalty till and the social buttons.
- **Founder portrait (0034)**: `agencies.founder_photo_url` is seeded once with
  `/images/founder-beavon-atambo.png` (served from
  `public/images/founder-beavon-atambo.png`). `FounderAvatar` renders it with
  `object-cover object-top` inside the founder frame and falls back to the "BA"
  initials whenever the URL is empty or the image fails to load, so a missing
  asset never shows a broken frame. Still editable per workspace.

## Web push config

`GET /api/notifications/config` now returns
`vapidKey: NEXT_PUBLIC_FIREBASE_VAPID_KEY ?? FIREBASE_VAPID_KEY ?? ""`, and the
browser client falls back to that endpoint when the build-time value was not
baked in — no more false "missing Firebase web config" banner.

## Verification

```
npx tsc --noEmit          # clean
npm run lint              # 0 errors
npm run check:ddl         # 35 migrations, all guarded
next build                # builds
```
