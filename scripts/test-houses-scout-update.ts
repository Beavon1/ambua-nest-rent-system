/**
 * Houses feed tags + Scout Portal share/deep-link update (ts-only suite).
 *
 * Covers:
 *  - multi-tag derivation: "3-Bedroom Own Compound at Marura" matches both
 *    the 3 Bedroom and Own Compound chips (ANR-ELD-004 scenario);
 *  - single-room inputs are rejected by every normaliser;
 *  - ?listing= parsing (code and internal id) and chip-less listing URLs;
 *  - share URL/caption content (rent, area, viewing fee when set, scout
 *    handle, desk line + Till) and the wa.me chat URL;
 *  - Scout Portal edge scope + error/empty-state separation (source checks);
 *  - www bundle carries the same ?listing= behaviour.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

import {
  deriveListingTags,
  isSingleRoomUnitInput,
  listingMatchesCategory,
  normalizeUnitCategory,
} from "../src/lib/marketplace/unit-categories";
import {
  matchesListingFilters,
  normalizeUnitTypeInput,
  parseListingFilters,
} from "../src/lib/marketplace/filters";
import {
  buildListingShareUrl,
  buildStatusCopyText,
  buildWhatsAppChatUrl,
  BOOKING_INSTRUCTIONS_LINE,
} from "../src/lib/marketplace/share";
import { normalizeHouseRequestInput } from "../src/lib/marketplace/house-requests";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const read = (rel: string) => readFileSync(path.join(ROOT, rel), "utf8");

test("multi-tag: 3-Bedroom Own Compound at Marura matches 3BR and OWN_COMPOUND", () => {
  const tags = deriveListingTags({
    title: "3-Bedroom Own Compound at Marura",
    description: "Spacious family home with own compound in Marura, Eldoret.",
    unitType: "3br_plus",
    unitCategory: "OWN_COMPOUND",
  });
  assert.ok(tags.includes("3BR"), `expected 3BR in ${tags.join(",")}`);
  assert.ok(tags.includes("OWN_COMPOUND"), `expected OWN_COMPOUND in ${tags.join(",")}`);

  const listing = {
    id: "lst_004",
    listingCode: "ANR-ELD-004",
    title: "3-Bedroom Own Compound at Marura",
    description: "Spacious family home with own compound in Marura, Eldoret.",
    unitType: "3br_plus",
    unitCategory: "OWN_COMPOUND",
    eldoretArea: "Marura",
    monthlyRentKes: 45000,
    availabilityStatus: "available",
    moderationStatus: "live",
    agentVerificationStatus: "verified",
  } as const;
  assert.equal(matchesListingFilters(listing, { unitCategory: "3BR" }), true);
  assert.equal(matchesListingFilters(listing, { unitCategory: "OWN_COMPOUND" }), true);
  assert.equal(matchesListingFilters(listing, { unitCategory: "2BR" }), false);
  assert.equal(
    listingMatchesCategory(
      { title: listing.title, unitType: listing.unitType, unitCategory: listing.unitCategory },
      "OWN_COMPOUND"
    ),
    true
  );
});

test("multi-tag: stored 3BR with compound copy gains OWN_COMPOUND, legacy-only stays single-tag", () => {
  assert.deepEqual(
    deriveListingTags({ title: "3 bedroom house in own compound, Marura", unitType: "3br_plus", unitCategory: "3BR" }),
    ["3BR", "OWN_COMPOUND"]
  );
  // No copy hints: the legacy bucket contributes only its own tier.
  assert.deepEqual(
    deriveListingTags({ title: "Family home near Marura", unitType: "3br_plus", unitCategory: "" }),
    ["3BR"]
  );
  assert.deepEqual(
    deriveListingTags({ title: "Shop to let in Langas", unitType: "commercial_shop", unitCategory: "" }),
    ["SHOP"]
  );
});

test("single-room spellings are rejected everywhere (never a bedsitter)", () => {
  for (const raw of ["single room", "single-room", "SingleRoom", "one room", "1 room"]) {
    assert.equal(isSingleRoomUnitInput(raw), true, raw);
    assert.equal(normalizeUnitCategory(raw), "", raw);
    assert.equal(normalizeUnitTypeInput(raw), "", raw);
  }
  // …while genuine neighbours still resolve.
  assert.equal(normalizeUnitCategory("single bedroom"), "1BR");
  assert.equal(normalizeUnitTypeInput("bedsitter"), "bedsitter");
  const rejected = normalizeHouseRequestInput({
    clientPhone: "0712345678",
    unitType: "single room",
    preferredAreas: ["Langas"],
    maxBudgetKes: 8000,
  });
  assert.equal(rejected.ok, false);
});

test("?listing= parses codes and internal ids; ?code= stays an alias", () => {
  const byCode = parseListingFilters(new URLSearchParams("listing=ANR-ELD-001"));
  assert.equal(byCode.listingRef, "ANR-ELD-001");
  assert.equal(byCode.code, "ANR-ELD-001");

  const byId = parseListingFilters(new URLSearchParams("listing=lst_abc123"));
  assert.equal(byId.listingRef, "lst_abc123");
  assert.equal(byId.code, "");

  const legacy = parseListingFilters(new URLSearchParams("code=ANR-ELD-002"));
  assert.equal(legacy.code, "ANR-ELD-002");
  assert.equal(legacy.listingRef, "ANR-ELD-002");

  const base = {
    listingCode: "ANR-ELD-001",
    unitType: "1br",
    eldoretArea: "Langas",
    monthlyRentKes: 12000,
    availabilityStatus: "taken",
  };
  assert.equal(
    matchesListingFilters({ ...base, id: "lst_abc123" }, { listingRef: "lst_abc123", availability: "all" }),
    true
  );
});

test("share URL + caption: title, area, rent, fee when set, scout handle, desk line only (no Till)", () => {
  const url = buildListingShareUrl("ANR-ELD-001");
  assert.equal(url, "https://ambuanestrealty.co.ke/houses/?listing=ANR-ELD-001");

  const caption = buildStatusCopyText({
    listingRef: "ANR-ELD-001",
    title: "Bed-sitter near Tamasha",
    eldoretArea: "Kisumu Road",
    monthlyRentKes: 9000,
    viewingFeeKes: 2500,
    scoutHandle: "@eldoret_home_link",
  });
  assert.match(caption, /Bed-sitter near Tamasha/);
  assert.match(caption, /Kisumu Road/);
  assert.match(caption, /KES 9,000\/month/);
  assert.match(caption, /Viewing fee charges apply: KES 2,500/);
  assert.match(caption, /@eldoret_home_link/);
  assert.ok(caption.includes(BOOKING_INSTRUCTIONS_LINE));
  assert.match(caption, /0722 712 935/);
  // The M-Pesa Till is internal billing detail: never on public captions.
  assert.doesNotMatch(caption, /9597373/);
  assert.doesNotMatch(caption, /M-Pesa Till/);
  assert.ok(caption.endsWith(url));

  // No published fee → no figure invented.
  const noFee = buildStatusCopyText({
    listingRef: "ANR-ELD-009",
    title: "2 bedroom in Pioneer",
    eldoretArea: "Pioneer",
    monthlyRentKes: 18000,
    viewingFeeKes: null,
  });
  assert.doesNotMatch(noFee, /Viewing fee charges apply:/);

  assert.ok(buildWhatsAppChatUrl(caption).startsWith("https://wa.me/?text="));
});

test("Scout Portal: house-requests API is in edge scope; error ≠ empty state", () => {
  const middleware = read("src/middleware.ts");
  assert.match(middleware, /"\/api\/house-requests"/);

  const tab = read("src/components/marketplace/ClientRequestsTab.tsx");
  assert.match(tab, /Could not load client requests\./);
  assert.match(tab, /requests\.length === 0 && error/);
  assert.match(tab, /No open house requests match your filters right now\./);
  assert.match(tab, /setRetryNonce/);
  assert.match(tab, /All Eldoret Areas/);
  assert.match(tab, /All Unit Types/);
  assert.doesNotMatch(tab, /UNIT_CATEGORIES\.map/);
});

test("Scout Portal units: share trio on My Units + after Post Unit", () => {
  const portal = read("src/components/scout/ScoutPortal.tsx");
  assert.match(portal, /ListingShareActions/);
  assert.match(portal, /ListingSharePanel/);
  assert.match(portal, /justPosted/);
  assert.match(portal, /Copy for Status/);
  assert.match(portal, /WhatsApp Chat/);
  assert.match(portal, /buildListingShareUrl/);
  assert.match(portal, /shareListingNative/);
});

test("www bundle: ?listing= deep link, share caption, no single-room chip, clean card layout", () => {
  const html = read("www-site/houses/index.html");
  assert.match(html, /https:\/\/ambuanestrealty\.co\.ke\/houses\//);
  assert.match(html, /\?listing=/);
  assert.match(html, /function shareText\(l\)/);
  assert.match(html, /data-similar/);
  assert.doesNotMatch(html, /Single Room/);
  // Clean mobile card: badges in one strip below the media, no floating
  // side rail over the video, one action row, and no Till anywhere.
  assert.match(html, /class="strip"/);
  assert.match(html, /data-play-toggle/);
  assert.match(html, /data-copy-status/);
  assert.match(html, /Copy for Status/);
  assert.match(html, /Rate \/ Details/);
  assert.doesNotMatch(html, /class="side"/);
  assert.doesNotMatch(html, /9597373/);
});
