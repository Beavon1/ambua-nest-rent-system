# www.ambuanestrealty.co.ke — `/houses` video feed bundle

The marketing site (`Beavon1/ambuanestrealty-site`) is a static GitHub Pages
site, so the public video feed ships as plain HTML/JS that talks to the portal's
CORS-locked public API (`https://portal.ambuanestrealty.co.ke/api/public/*`).

**Publication status:** the Scout Portal card in `index.html` is ready locally,
but has not been pushed to the separate `ambuanestrealty-site` repository or
made live by this branch. Publish that file to the site's `main` branch when
the separate-site deployment is authorized; the diff only adds the card and its
styles and retains the existing houses and Rent Management Portal sections.

Copy these files into the root of the `ambuanestrealty-site` repository. `index.html`
is the complete public landing bundle, including the existing houses and Rent
Management Portal sections plus the emerald/white Scout Portal card:

```
index.html               → /                      (public landing + Scout Portal actions)
houses/index.html        → /houses              (the vertical video feed + filters + PWA install)
manifest.webmanifest     → /manifest.webmanifest
sw.js                    → /sw.js               (app-shell cache; API + videos stay network-only)
icons/*.png              → /icons/
```

Then:

1. The complete `index.html` already includes the manifest link and houses banner.
   When updating an older landing page, retain those elements and append
   `https://www.ambuanestrealty.co.ke/houses` to `sitemap.xml`.
2. GitHub Pages serves `houses/index.html` at both `/houses` and `/houses/`.
3. Nothing else is required — CORS for `https://www.ambuanestrealty.co.ke` is
   already allowed by the portal (`src/middleware.ts` + `src/lib/marketplace/cors.ts`).

Deep links understood by the page: `?listing=ANR-ELD-001` (canonical share
URL, also accepts the internal listing id), `?code=ANR-ELD-001` (legacy
alias), `?type=1br` / `?category=3BR`, `?area=Langas,Kapsoya`,
`?max_rent=12000`, `#request` (opens the House Request form) — the same URLs
the WhatsApp auto-matcher sends. A deep-linked taken/reserved unit shows its
status with “Show similar units” + “Post a House Request” actions; a
taken/archived ref with no live card shows the same notice as the empty
state instead of a blank feed.

## Data schemas (feed + partners)

Public listing (`GET /api/public/listings`, also typed as `PublicListing`):

```jsonc
{
  "id": "string (internal)", "listingCode": "ANR-ELD-001",
  "title": "string", "description": "string",
  "unitType": "bedsitter|1br|2br|3br_plus|commercial_shop (legacy bucket)",
  "unitCategory": "BEDSITTER|STUDIO|1BR|2BR|3BR|4BR|5BR|OWN_COMPOUND|SHOP|OTHER (primary)",
  "listingTags": ["3BR", "OWN_COMPOUND"],   // every chip this listing matches
  "eldoretArea": "Marura", "landmark": "near …",
  "monthlyRentKes": 45000, "depositKes": 45000,
  "viewingFeeKes": 2500,                    // null = "Viewing fee charges apply" (no figure)
  "videoUrl": "…", "tiktokVideoUrl": "…|null", "tiktokEmbedUrl": "…|null",
  "thumbnailUrl": "…", "photoUrls": [], "amenities": [],
  "availabilityStatus": "available|reserved|taken",
  "managedBy": "AGENT|LANDLORD", "freshness": {}, "lastVerifiedAt": "ISO",
  "agent": { "id": "…", "name": "…", "agencyName": "…", "phone": "254…",
             "whatsappPhone": "254…", "tiktokHandle": "…|null", "verified": true }
}
```

`listingTags` is derived server-side (`deriveListingTags` in
`src/lib/marketplace/unit-categories.ts`) from the stored category plus
title/description keywords, so “3-Bedroom Own Compound at Marura”
(`ANR-ELD-004`) matches both the **3 Bedroom** and **Own Compound** chips.
Feed chips are exactly: All, Bedsitter, 1 Bedroom, 2 Bedroom, 3 Bedroom,
4 Bedroom, 5 Bedroom, Own Compound, Commercial Shop — single rooms are
deliberately absent everywhere.

Move-In partner (`GET /api/move-in-services`, admin CRUD + JSON import):

```jsonc
{
  "id": "movein-eld-cleaning-verified",
  "name": "Eldoret Deep Clean Services",
  "category": "MOVERS|CLEANING|GAS_WATER|PEST_CONTROL|WIFI_CCTV",
  "phone": "254700000000",                 // canonical; "" until the partner claims it
  "areaCoverage": "Langas, Pioneer, Kapsoya, Elgon View, Town/CBD, Racecourse",
  "pricingNote": "Deep-clean package from KES 3,500 (bedsitter) · …",
  "verified": true, "active": true         // only active+verified are public
}
```

Partner cards always carry “Direct contact · no commission · no referral
fee” and the directory states partner contacts are separate from the
Ambua Nest desk line (0722 712 935) and M-Pesa Till 9597373
(Beavon Atambo).

## GitHub Pages build / cache verification

```bash
npm run verify:github-pages   # bundle surface + patch blob + SW cache versions
npm run test:houses-update    # tags, share text, ?listing=, scout edge scope
npm run test:scout            # incl. patch byte-identity vs this bundle
```

`www-site/sw.js` is versioned (`anr-www-v5`): bump the `CACHE` suffix
whenever `houses/index.html` changes so returning visitors bust the old
app shell. The patch (`ambuanestrealty-site.patch`, base blob `9933364`)
must be regenerated against that base whenever the bundle changes —
`verify:github-pages` fails if its post-image blob no longer matches
`houses/index.html`. Apply to the site repo with `git am` as below; the
resulting `houses/index.html` is byte-identical to the bundle here.

The portal serves an identical React version at
`https://portal.ambuanestrealty.co.ke/houses` (`src/app/houses`). The static
bundle also includes opt-in house-match alerts and a management sheet; deploy
`www-site/sw.js` alongside `houses/index.html` so Web Push actions work. The
incremental patch covers `houses/index.html`; copy the updated `sw.js` separately.

## One-shot apply

The site repo already contains the `/houses` bundle (commit `c13a67c`). The
`ambuanestrealty-site.patch` in this folder is the incremental update on top of
that commit: the TikTok video embeds, TikTok profile and "Open on TikTok" links,
`?agent=` deep links, the Ambua Nest Realty branding fixes, the resilient House
Request modal (explicit portal API base, "Failed to fetch" → Retry + WhatsApp
fallback) **and** the Eldoret house-hunter location + viewing-fee display.

The patch is generated cleanly against `houses/index.html` blob `9933364`
(one file changed) and applies to commit `c13a67c`. It replaces the previous
version of this patch; apply only this one.

### What the viewing-fee update adds

* **Approximate location** on every card and in the "Is this still available?"
  sheet: `1-Bedroom · Kisumu Road (near Tamasha)`. The landmark comes from the
  API's `landmark` field (parsed from the caption server-side) with the same
  `near …` fallback in this bundle for cached/older payloads. The exact plot or
  apartment name is never published.
* **Viewing-fee notice next to Call and WhatsApp** on every listing:
  * `Viewing fee charges apply: KES 500` when the agent published
    `viewingFeeKes > 0`;
  * `Viewing fee charges apply` when `viewingFeeKes` is `null`/absent.
* Both fields arrive from the portal's public feed
  (`GET /api/public/listings`); no agent-private data is used, and nothing else
  about the page's filters, share links or House Request flow changes.

```bash
git clone https://github.com/Beavon1/ambuanestrealty-site && cd ambuanestrealty-site
git am ../ambua-nest-rent-system/www-site/ambuanestrealty-site.patch
git push
```

The patch is verified in `npm run test:scout`: applied to the pre-image it must
reproduce `www-site/houses/index.html` byte-for-byte (the bundle and the patch
can never drift).
