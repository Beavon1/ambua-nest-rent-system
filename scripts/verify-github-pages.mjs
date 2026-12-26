#!/usr/bin/env node
/**
 * GitHub Pages bundle / cache verification for www.ambuanestrealty.co.ke.
 *
 * Run: npm run verify:github-pages
 *
 * Checks the static bundle that is copied to the `ambuanestrealty-site`
 * repository root for GitHub Pages:
 *   1. Required files exist (houses page, SW, manifest, icons, landing).
 *   2. The /houses bundle carries the canonical share URL
 *      (https://ambuanestrealty.co.ke/houses/?listing=<id>), the exact
 *      chip set (All, Bedsitter, 1–5 Bedroom, Own Compound, Commercial
 *      Shop — no single-room chip), the viewing-fee notice function, and
 *      the Move-In disclosure naming the agency desk line only (no Till).
 *   3. `ambuanestrealty-site.patch` still reproduces the bundle
 *      byte-for-byte (its post-image git blob hash matches the file).
 *   4. Service-worker caches are versioned so a new bundle busts the old
 *      app shell instead of serving stale /houses HTML.
 *   5. No legacy trading name leaks into the bundle.
 *
 * Exits non-zero on the first failing group (all failures are printed).
 */
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const failures = [];
const check = (label, ok, detail = "") => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures.push(label);
};
const read = (rel) => readFileSync(path.join(ROOT, rel), "utf8");

// 1. Files -----------------------------------------------------------------
for (const rel of [
  "www-site/houses/index.html",
  "www-site/index.html",
  "www-site/sw.js",
  "www-site/manifest.webmanifest",
  "www-site/icons/icon-192.png",
  "www-site/icons/icon-512.png",
  "www-site/icons/icon-maskable-192.png",
  "www-site/icons/icon-maskable-512.png",
  "www-site/ambuanestrealty-site.patch",
]) {
  check(`exists: ${rel}`, existsSync(path.join(ROOT, rel)));
}

const html = read("www-site/houses/index.html");

// 2. Bundle surface ---------------------------------------------------------
check(
  "canonical share URL (?listing= on ambuanestrealty.co.ke)",
  html.includes("https://ambuanestrealty.co.ke/houses/") && html.includes("?listing="),
);
check("share caption builder present", html.includes("function shareText(l)"));
check(
  "agency desk line in booking instructions (no Till on the public page)",
  html.includes("0722 712 935") && !html.includes("9597373") && !html.includes("M-Pesa Till"),
);
check(
  "chip set is All + Bedsitter + 1–5 Bedroom + Own Compound + Commercial Shop",
  html.includes("var TYPES = [['BEDSITTER','Bedsitter'],['1BR','1 Bedroom'],['2BR','2 Bedroom'],['3BR','3 Bedroom'],['4BR','4 Bedroom'],['5BR','5 Bedroom'],['OWN_COMPOUND','Own Compound'],['SHOP','Commercial Shop']];"),
);
check("no single-room chip or SINGLE_ROOM filter", !/['"]SINGLE_ROOM['"]|\bSingle Room\b/.test(html));
check("viewing-fee notice helper", html.includes("function feeNotice(l)"));
check("deep-link taken/archived banner", html.includes("data-similar") && html.includes("This listing is no longer available"));
check("Move-In & Setup directory present", html.includes("Move-In &amp; Setup"));
check(
  "partner disclosure names the desk line only (no Till)",
  html.includes("Partner contacts are separate from the Ambua Nest desk line (0722 712 935)"),
);
check("no legacy trading name", !/eldoret house finder/i.test(html));

// 3. Patch sync -------------------------------------------------------------
const patch = read("www-site/ambuanestrealty-site.patch");
const section = patch.split("diff --git a/houses/index.html b/houses/index.html")[1] ?? "";
const blob = (content) =>
  createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0${content}`).digest("hex");
const index = /index ([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})/.exec(section);
check(
  "patch post-image blob matches bundled houses/index.html",
  Boolean(index) && index[1].startsWith("9933364") && index[2].startsWith(blob(html).slice(0, 7)),
  index ? `index ${index[1].slice(0, 7)}..${index[2].slice(0, 7)} vs bundle ${blob(html).slice(0, 7)}` : "no index line",
);

// 4. Service-worker cache versioning ---------------------------------------
const wwwSw = read("www-site/sw.js");
const wwwCache = /const CACHE = '([^']+)'/.exec(wwwSw)?.[1] ?? "";
check("www service worker cache is versioned (anr-www-vN, N>=2)", /^anr-www-v([2-9]|\d{2,})$/.test(wwwCache), wwwCache);
check("www SW shells /houses/", wwwSw.includes("'/houses/'"));
const portalSw = read("public/sw.js");
const portalCache = /const CACHE = '([^']+)'/.exec(portalSw)?.[1] ?? "";
check("portal service worker cache version bumped (ambua-offline-vN, N>=4)", /^ambua-offline-v([4-9]|\d{2,})$/.test(portalCache), portalCache);

// ---------------------------------------------------------------------------
if (failures.length) {
  console.error(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log("\nGitHub Pages bundle + cache verification passed.");
