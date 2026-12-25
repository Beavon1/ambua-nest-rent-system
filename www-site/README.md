# www.ambuanestrealty.co.ke — `/houses` video feed bundle

The marketing site (`Beavon1/ambuanestrealty-site`) is a static GitHub Pages
site, so the public video feed ships as plain HTML/JS that talks to the portal's
CORS-locked public API (`https://portal.ambuanestrealty.co.ke/api/public/*`).

Copy these files into the root of the `ambuanestrealty-site` repository:

```
houses/index.html        → /houses              (the vertical video feed + filters + PWA install)
manifest.webmanifest     → /manifest.webmanifest
sw.js                    → /sw.js               (app-shell cache; API + videos stay network-only)
icons/*.png              → /icons/
```

Then:

1. Add `<link rel="manifest" href="/manifest.webmanifest">` to `index.html` and a
   banner linking to `/houses` (e.g. "🎥 Watch houses in Eldoret"), and append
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
and `?agent=` deep links in `houses/index.html`. The same patch also carries the
Ambua Nest Realty branding fixes and the resilient House Request modal (explicit
portal API base, "Failed to fetch" → Retry + WhatsApp fallback). It replaces the
previous version of this patch; apply only this one to commit `c13a67c`.

```bash
git clone https://github.com/Beavon1/ambuanestrealty-site && cd ambuanestrealty-site
git am ../ambua-nest-rent-system/www-site/ambuanestrealty-site.patch
git push
```
