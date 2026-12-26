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

Deep links understood by the page: `?code=ANR-ELD-001`, `?type=1br`,
`?area=Langas,Kapsoya`, `?max_rent=12000`, `#request` (opens the House Request
form) — the same URLs the WhatsApp auto-matcher sends.

The portal serves an identical React version at
`https://portal.ambuanestrealty.co.ke/houses` (`src/app/houses`).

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
