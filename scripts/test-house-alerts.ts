import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import vm from "node:vm";
import test from "node:test";
import {
  HOUSE_ALERT_CHANNELS, HOUSE_ALERT_UNIT_TAGS, houseAlertCommandStatus, houseAlertManageUrl, houseAlertMessage,
  houseAlertPushPayload, houseAlertRetryAt, matchesHouseAlertRequest, nextHouseAlertSlot,
  normalizeHouseAlertAreas, normalizeHouseAlertPreferences, normalizeHouseAlertTags, orderedHouseAlertChannels,
  publicHouseAlertListing, shouldQueueHouseAlerts, tryHouseAlertRegistration, type HouseAlertListing, type HouseAlertRequest,
} from "../src/lib/marketplace/house-alerts";
import { normalizeHouseRequestInput, parseHouseRequestAreaFilter } from "../src/lib/marketplace/house-requests";
import {
  ALL_AREAS_LABEL, ALL_AREAS_SELECTION, ELDORET_AREAS, HOUSE_REQUEST_AREA_OPTIONS, HOUSE_REQUEST_FEATURED_AREAS,
  canonicalArea, isAllAreasActive, parseSelectedAreas, selectedAreaLabels, selectedAreasInclude,
  storedSelectedAreas, toggleAreaSelection,
} from "../src/lib/marketplace/constants";
import { sanitizePublicListingText } from "../src/lib/marketplace/listing-copy";
import { validateUnitType } from "../src/lib/marketplace/policy";
import { buildListingShareText } from "../src/lib/marketplace/share";
import { houseAlertTokenHash, houseRequestIdempotencyKey, normalizeHouseAlertPushSubscription, validHouseAlertToken, validPushEndpoint } from "../src/lib/marketplace/house-alert-security";
import { houseAlertChannelConfigured, houseAlertFailureAllowsFallback, houseAlertPushTopic, sendHouseAlertHook, sendHouseAlertPushToFirstAvailable, sendHouseAlertWhatsApp } from "../src/lib/marketplace/house-alert-delivery";
import { HOUSE_ALERT_DDL, HOUSE_ALERT_SCHEMA_PROBE, HOUSE_REQUEST_DDL } from "../src/db/house-alert-ddl";
import { houseAlertChannelUnion } from "../src/lib/marketplace/house-alert-sql";
import { PgDialect } from "drizzle-orm/pg-core";
import { sql } from "drizzle-orm";

const token = "a".repeat(43);
const listing: HouseAlertListing = {
  id: "lst_house_123", listingCode: "ANR-ELD-123", title: "3-Bedroom Own Compound near Tamasha", description: "Secure compound",
  unitType: "3br_plus", unitCategory: "3BR", eldoretArea: "Kisumu Road", monthlyRentKes: 18000,
  moderationStatus: "live", availabilityStatus: "available", visibilityScope: "PUBLIC", auditStatus: "clean", agentVerificationStatus: "verified",
};
const request: HouseAlertRequest = {
  alertOptIn: true, status: "open", preferredAreas: ["Kisumu Rd Eldoret"], alertUnitTags: ["OWN_COMPOUND"], maxBudgetKes: 18000,
};

function normalize(extra: Record<string, unknown> = {}) {
  return normalizeHouseRequestInput({ clientPhone: "0712345678", unitCategory: "2BR", area: "Kisumu Rd Eldoret", budgetMaxKes: "12k", ...extra });
}

test("house alerts are opt-in and explicit false overrides channel selection", () => {
  const off = normalize();
  assert.equal(off.ok, true);
  if (off.ok) assert.deepEqual({ optIn: off.data.alertOptIn, channels: off.data.alertChannels }, { optIn: false, channels: [] });
  const explicit = normalize({ alertOptIn: false, alertChannels: ["whatsapp"], preferredCorridors: ["Unknown"] });
  assert.equal(explicit.ok, true);
  if (explicit.ok) assert.deepEqual(explicit.data.alertChannels, []);
  const on = normalize({ alertOptIn: true, alertChannels: ["sms", "whatsapp", "web_push", "sms"] });
  assert.equal(on.ok, true);
  if (on.ok) {
    assert.equal(on.data.alertOptIn, true);
    assert.deepEqual(on.data.alertChannels, ["web_push", "whatsapp", "sms"]);
    assert.deepEqual(on.data.alertUnitTags, ["2BR"]);
    assert.deepEqual(on.data.preferredAreas, ["Kisumu Road"]);
  }
  assert.equal(normalize({ alertChannels: ["sms"] }).ok, true);
  assert.equal(normalize({ alertOptIn: true }).ok, false);
  assert.equal(normalize({ alertOptIn: true, alertChannels: ["email"] }).ok, false);
  assert.equal(normalize({ alertOptIn: true, alertChannels: ["sms"], budgetMaxKes: "-5000" }).ok, false);
});

test("single rooms are strictly rejected and only allowed unit tags are stored", () => {
  for (const value of ["single", "single room", "single-room", "one room", "1 room", "SINGLE_ROOM", "room"]) {
    assert.equal(normalize({ unitCategory: value }).ok, false, value);
    assert.equal(normalize({ unitTags: [value] }).ok, false, value);
  }
  assert.deepEqual(normalizeHouseAlertTags(["Bedsitter", "1 Bedroom", "2BR", "3BR", "4 Bedroom", "5BR", "Own Compound", "Commercial Shop"]), { ok: true, tags: [...HOUSE_ALERT_UNIT_TAGS] });
  assert.equal(normalizeHouseAlertTags(["STUDIO"]).ok, false);
  assert.equal(normalizeHouseAlertTags(["OTHER"]).ok, false);
  assert.equal(normalizeHouseAlertTags(["6BR"]).ok, false);
  assert.equal(normalize({ unitCategory: "STUDIO", alertOptIn: true, alertChannels: ["sms"] }).ok, false);
  assert.equal(normalize({ unitCategory: "STUDIO", alertOptIn: false }).ok, true);
  assert.equal(normalize({ unitCategory: "OTHER", alertOptIn: false }).ok, true);
  assert.equal(normalize({ unitCategory: "single bedroom" }).ok, true); // a 1-bedroom is not a single room
  assert.equal(validateUnitType("single bedroom").ok, true);
  assert.equal(validateUnitType("single room").ok, false);
  assert.equal(validateUnitType("5BR").ok, true);
});

test("corridors normalize and opt-in requires a known area and positive budget", () => {
  assert.deepEqual(normalizeHouseAlertAreas({ preferredCorridors: ["Iten Rd Eldoret", "Iten Road", "Kisumu Road Eldoret"] }).areas, ["Iten Road", "Kisumu Road"]);
  assert.equal(normalize({ alertOptIn: true, alertChannels: ["sms"], preferredCorridors: ["Unknown"] }).ok, false);
  assert.equal(normalize({ alertOptIn: true, alertChannels: ["sms"], budgetMaxKes: 0 }).ok, false);
  assert.equal(normalizeHouseAlertPreferences({ alertOptIn: true, alertChannels: ["sms"] }, { unitCategory: "1BR", preferredAreas: ["Iten Road"], budget: 2000001 }).ok, false);
  assert.deepEqual(orderedHouseAlertChannels(["sms", "web push", "WhatsApp", "sms"]), [...HOUSE_ALERT_CHANNELS]);
});

test("featured multi-area chips and Scout filters share canonical locations", () => {
  assert.deepEqual(HOUSE_REQUEST_FEATURED_AREAS, ["Kapsoya", "Marura", "Ndupawa", "Teleview", "Kisumu Road", "Iten Road", "Pioneer", "Elgon View", "Langas", "Racecourse"]);
  assert.deepEqual(HOUSE_REQUEST_AREA_OPTIONS.slice(0, 10), HOUSE_REQUEST_FEATURED_AREAS);
  assert.equal(new Set(HOUSE_REQUEST_AREA_OPTIONS).size, ELDORET_AREAS.length);
  assert.deepEqual(parseHouseRequestAreaFilter(["Kapsoya,Marura", "Ndupawa", "kisumu rd eldoret", "Marura"]), { areas: ["Kapsoya", "Marura", "Ndupawa", "Kisumu Road"], invalid: false });
  assert.deepEqual(parseHouseRequestAreaFilter(["Unknown"]), { areas: [], invalid: true });
  assert.deepEqual(parseHouseRequestAreaFilter(["Unknown", "Teleview"]), { areas: ["Teleview"], invalid: true });
  // The `all` sentinel is "no area constraint", not an unknown area.
  assert.deepEqual(parseHouseRequestAreaFilter(["all"]), { areas: [], invalid: false });
  assert.deepEqual(parseHouseRequestAreaFilter(["All Areas", "Langas"]), { areas: ["Langas"], invalid: false });
  const all = normalize({ alertOptIn: true, alertChannels: ["sms"], preferredAreas: [...ELDORET_AREAS] });
  assert.equal(all.ok, true);
  if (all.ok) assert.equal(all.data.preferredAreas.length, ELDORET_AREAS.length);
  const portal = readFileSync("src/components/scout/ScoutPortal.tsx", "utf8");
  const board = readFileSync("src/components/marketplace/ClientRequestsTab.tsx", "utf8");
  // Item 2 of the multi-tenant release renamed this board "House Requests";
  // the badge still carries the live open count fetched with `countOnly=1`.
  assert.match(portal, /House Requests \(\{openRequestCount\}\)/);
  assert.match(portal, /countOnly=1/);
  assert.match(portal, /60_000/);
  assert.match(board, /HOUSE_REQUEST_AREA_OPTIONS\.map/);
  assert.match(board, /All Areas/);
  assert.match(board, /Selected areas/);
  assert.match(board, /All Eldoret Areas|ALL_AREAS_LABEL/);
  assert.match(board, /params\.append\("area", area\)/);
  const registration = readFileSync("src/components/scout/ScoutRegistrationForm.tsx", "utf8");
  assert.match(registration, /HOUSE_REQUEST_AREA_OPTIONS\.map/);
  assert.match(registration, /All Areas/);
  assert.match(portal, /HOUSE_REQUEST_AREA_OPTIONS\.map/);
  assert.match(portal, /All Areas/);
  const profile = readFileSync("src/app/api/scout/profile/route.ts", "utf8");
  assert.match(profile, /operatingEstates: z\.array\(z\.string\(\)\.trim\(\)\.max\(40\)\)\.min\(1\)\.max\(60\)/);
});

test("spelling aliases normalize to canonical Eldoret areas", () => {
  // The two aliases the brief calls out explicitly, plus case/spacing variants.
  assert.equal(canonicalArea("Capsoya"), "Kapsoya");
  assert.equal(canonicalArea("capsoya"), "Kapsoya");
  assert.equal(canonicalArea("  CAPSOYA  "), "Kapsoya");
  assert.equal(canonicalArea("Dupawa"), "Ndupawa");
  assert.equal(canonicalArea("dupawa"), "Ndupawa");
  assert.equal(canonicalArea("NdUpAwA"), "Ndupawa");
  assert.equal(canonicalArea("Kisumu Rd Eldoret"), "Kisumu Road");
  const normalized = normalize({ selectedAreas: ["Capsoya", "Dupawa", "Marura", "Teleview"] });
  assert.equal(normalized.ok, true);
  if (normalized.ok) {
    assert.deepEqual(normalized.data.selectedAreas, ["Kapsoya", "Ndupawa", "Marura", "Teleview"]);
    assert.deepEqual(normalized.data.preferredAreas, ["Kapsoya", "Ndupawa", "Marura", "Teleview"]);
    assert.equal(normalized.data.area, "Kapsoya");
  }
});

test("location chips are strictly additive with a mutually exclusive All Areas toggle", () => {
  // Selecting in sequence keeps every pick active.
  let selection = toggleAreaSelection([], "Kapsoya");
  selection = toggleAreaSelection(selection, "Marura");
  selection = toggleAreaSelection(selection, "Ndupawa");
  selection = toggleAreaSelection(selection, "Teleview");
  assert.deepEqual(selection, ["Kapsoya", "Marura", "Ndupawa", "Teleview"]);
  assert.equal(isAllAreasActive(selection), false);
  // Tapping an active chip removes it and leaves the others untouched.
  assert.deepEqual(toggleAreaSelection(selection, "Marura"), ["Kapsoya", "Ndupawa", "Teleview"]);
  // All Areas clears every individual pick.
  assert.deepEqual(toggleAreaSelection(selection, ALL_AREAS_SELECTION), [ALL_AREAS_SELECTION]);
  assert.equal(isAllAreasActive([ALL_AREAS_SELECTION]), true);
  // Picking a specific area auto-clears All Areas.
  assert.deepEqual(toggleAreaSelection([ALL_AREAS_SELECTION], "Langas"), ["Langas"]);
  assert.deepEqual(toggleAreaSelection([ALL_AREAS_SELECTION], "All Areas"), []);
  // Storage is the sentinel or canonical labels, never both.
  assert.deepEqual(storedSelectedAreas([ALL_AREAS_SELECTION]), [ALL_AREAS_SELECTION]);
  assert.deepEqual(storedSelectedAreas(["Capsoya", "Dupawa"]), ["Kapsoya", "Ndupawa"]);
  assert.deepEqual(parseSelectedAreas(["all"]), { all: true, areas: [], invalid: [] });
  assert.deepEqual(parseSelectedAreas(["All Areas", "Kapsoya"]), { all: true, areas: ["Kapsoya"], invalid: [] });
  assert.deepEqual(parseSelectedAreas(["Capsoya", "Nowhere"]), { all: false, areas: ["Kapsoya"], invalid: ["Nowhere"] });
  // Scout card pills: one badge for ["all"], compact pills otherwise.
  assert.deepEqual(selectedAreaLabels([ALL_AREAS_SELECTION]), [ALL_AREAS_LABEL]);
  assert.deepEqual(selectedAreaLabels(["Kapsoya", "Marura", "Ndupawa"]), ["Kapsoya", "Marura", "Ndupawa"]);
  assert.equal(selectedAreasInclude([ALL_AREAS_SELECTION], "Racecourse"), true);
  assert.equal(selectedAreasInclude(["Kapsoya", "Marura"], "Marura"), true);
  assert.equal(selectedAreasInclude(["Kapsoya", "Marura"], "Langas"), false);
});

test("requests store selectedAreas as ['all'] or canonical labels, never both", () => {
  const all = normalize({ selectedAreas: [ALL_AREAS_SELECTION] });
  assert.equal(all.ok, true);
  if (all.ok) {
    assert.deepEqual(all.data.selectedAreas, [ALL_AREAS_SELECTION]);
    assert.deepEqual(all.data.preferredAreas, []);
    assert.equal(all.data.area, "");
  }
  const allSpelledOut = normalize({ selectedAreas: ["All Areas"] });
  assert.equal(allSpelledOut.ok, true);
  if (allSpelledOut.ok) assert.deepEqual(allSpelledOut.data.selectedAreas, [ALL_AREAS_SELECTION]);
  // All Areas is a valid alert criterion without enumerating every estate.
  const allAlerts = normalize({ selectedAreas: [ALL_AREAS_SELECTION], alertOptIn: true, alertChannels: ["web_push"], maxBudgetKes: "15k" });
  assert.equal(allAlerts.ok, true);
  if (allAlerts.ok) assert.equal(allAlerts.data.alertOptIn, true);
  // The chip state wins over a stale legacy `area` value riding along.
  const stale = normalize({ area: "Action", selectedAreas: ["Marura", "Teleview"] });
  assert.equal(stale.ok, true);
  if (stale.ok) {
    assert.deepEqual(stale.data.selectedAreas, ["Marura", "Teleview"]);
    assert.equal(stale.data.area, "Marura");
  }
  // Unknown areas are still rejected; single rooms stay impossible.
  assert.equal(normalize({ selectedAreas: ["Nowhere"] }).ok, false);
  assert.equal(normalize({ selectedAreas: [ALL_AREAS_SELECTION], unitCategory: "SINGLE_ROOM" }).ok, false);
});

test("matcher honors selectedAreas ['all'] and multi-corridor selections", () => {
  const multi = { ...request, selectedAreas: ["Kapsoya", "Marura", "Ndupawa", "Teleview"], preferredAreas: [] };
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Marura" }, multi), true);
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Teleview" }, multi), true);
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Langas" }, multi), false);
  const everything = { ...request, selectedAreas: [ALL_AREAS_SELECTION], preferredAreas: [] };
  for (const area of ["Kapsoya", "Marura", "Langas", "Racecourse", "Town/CBD"]) {
    assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: area }, everything), true, area);
  }
  // Unit tag and budget rules still apply to an All Areas request.
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Langas", monthlyRentKes: 18001 }, everything), false);
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Langas" }, { ...everything, alertUnitTags: ["5BR"] }), false);
  // A stored ['all'] row (as it comes back from the database) matches too.
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Kapsoya" }, { ...request, preferredAreas: [ALL_AREAS_SELECTION], selectedAreas: undefined }), true);
});

test("Scout board and intake routes share the selectedAreas contract", () => {
  const boardRoute = readFileSync("src/app/api/house-requests/route.ts", "utf8");
  const publicRoute = readFileSync("src/app/api/public/house-requests/route.ts", "utf8");
  const board = readFileSync("src/components/marketplace/ClientRequestsTab.tsx", "utf8");
  const form = readFileSync("src/components/marketplace/PublicHouseRequestForm.tsx", "utf8");
  // Rows expose selectedAreas; All Areas requests survive any area filter.
  assert.match(boardRoute, /selectedAreas: row\.preferredAreas/);
  assert.match(boardRoute, /ALL_AREAS_SELECTION} = ANY\(\$\{houseRequests\.preferredAreas\}\)/);
  assert.match(boardRoute, /preferredAreas: selectedAreas/);
  // Public intake accepts and stores the sentinel.
  assert.match(publicRoute, /selectedAreas: z\.array/);
  assert.match(publicRoute, /preferredAreas: selectedAreas/);
  assert.match(publicRoute, /allAreas: areaInput\.all/);
  // Scout cards render one badge for ["all"] and compact pills otherwise.
  assert.match(board, /selectedAreaLabels\(/);
  assert.match(board, /toggleAreaSelection\(current, area\)/);
  // The public form is additive and sends selectedAreas.
  assert.match(form, /toggleAreaSelection\(current, option\)/);
  assert.match(form, /selectedAreas/);
  assert.equal(/preferredAreas: \[\.\.\.ELDORET_AREAS\]/.test(form), false);
});

test("www bundle mirrors the selectedAreas sentinel", () => {
  const html = readFileSync("www-site/houses/index.html", "utf8");
  assert.match(html, /sel\.all = !sel\.all/);
  assert.match(html, /selectedAreas: sel\.all \? \['all'\] : sel\.areas\.slice\(\)/);
  assert.match(html, /if \(sel\.all\) sel\.areas = \[\]/);
});

test("matcher uses public state, normalized area, listingTags and inclusive monthly budget", () => {
  assert.equal(matchesHouseAlertRequest(listing, request), true);
  assert.equal(matchesHouseAlertRequest({ ...listing, listingTags: ["SHOP"] }, { ...request, alertUnitTags: ["SHOP", "5BR"] }), true);
  assert.equal(matchesHouseAlertRequest({ ...listing, eldoretArea: "Iten Road" }, request), false);
  assert.equal(matchesHouseAlertRequest({ ...listing, monthlyRentKes: 18001 }, request), false);
  assert.equal(matchesHouseAlertRequest({ ...listing, monthlyRentKes: 18000 }, request), true);
  assert.equal(matchesHouseAlertRequest({ ...listing, availabilityStatus: "taken" }, request), false);
  assert.equal(matchesHouseAlertRequest({ ...listing, visibilityScope: "PRIVATE" }, request), false);
  assert.equal(matchesHouseAlertRequest({ ...listing, auditStatus: "blocked" }, request), false);
  assert.equal(matchesHouseAlertRequest({ ...listing, agentVerificationStatus: "pending" }, request), false);
  assert.equal(matchesHouseAlertRequest(listing, { ...request, alertOptIn: false }), false);
  assert.equal(matchesHouseAlertRequest(listing, { ...request, status: "closed" }), false);
  assert.equal(matchesHouseAlertRequest(listing, { ...request, expiresAt: new Date(Date.now() - 1) }), false);
  assert.equal(matchesHouseAlertRequest(listing, { ...request, alertUnitTags: ["5BR"] }), false);
});

test("publication hooks trigger only on transitions into public availability", () => {
  assert.equal(publicHouseAlertListing(listing), true);
  assert.equal(shouldQueueHouseAlerts(null, listing), true);
  assert.equal(shouldQueueHouseAlerts({ ...listing, moderationStatus: "pending" }, listing), true);
  assert.equal(shouldQueueHouseAlerts({ ...listing, availabilityStatus: "taken" }, listing), true);
  assert.equal(shouldQueueHouseAlerts({ ...listing, visibilityScope: "PRIVATE" }, listing), true);
  assert.equal(shouldQueueHouseAlerts({ ...listing, agentVerificationStatus: "pending" }, listing), true);
  assert.equal(shouldQueueHouseAlerts(listing, { ...listing, title: "Edited title" }), false);
  assert.equal(shouldQueueHouseAlerts(listing, { ...listing, monthlyRentKes: 19000 }), false);
  assert.equal(shouldQueueHouseAlerts(listing, { ...listing, availabilityStatus: "reserved" }), false);
});

test("alerts use the apex listing ID, desk contact and pause/unsubscribe controls without Till", () => {
  const message = houseAlertMessage({ id: listing.id!, listingCode: listing.listingCode, title: listing.title!, eldoretArea: listing.eldoretArea!, monthlyRentKes: listing.monthlyRentKes! }, token);
  assert.equal(message.listingUrl, "https://ambuanestrealty.co.ke/houses/?listing=lst_house_123");
  assert.match(message.text, /0722712935/);
  assert.match(message.text, /Pause \/ unsubscribe/);
  assert.doesNotMatch(message.text, /9597373|M-Pesa Till/);
  assert.equal(message.manageUrl, `https://portal.ambuanestrealty.co.ke/houses?alert_token=${token}`);
  assert.equal(houseAlertManageUrl(token, "https://portal.ambuanestrealty.co.ke/houses?x=1"), `https://portal.ambuanestrealty.co.ke/houses?x=1&alert_token=${token}`);
  const push = houseAlertPushPayload({ id: listing.id!, title: "House M-Pesa Till 9597373", eldoretArea: "Kisumu Road", monthlyRentKes: 18000 }, token);
  assert.deepEqual(push.actions.map((action) => action.action), ["pause", "unsubscribe"]);
  assert.equal(push.data.type, "house-alert");
  assert.equal(push.data.url, message.listingUrl);
  assert.doesNotMatch(push.body, /9597373|M-Pesa Till/);
  assert.equal(sanitizePublicListingText("House M-Pesa Till 9 597 373"), "House payment details");
  assert.doesNotMatch(buildListingShareText({ listingRef: "ANR-ELD-123", title: "House Till 9597373", eldoretArea: "Kapsoya", monthlyRentKes: 12000 }), /9597373|M-Pesa Till/);
});

test("rate limits are durable-policy inputs with EAT daily reset and exponential retries", () => {
  const now = new Date("2026-12-26T10:00:00Z");
  assert.equal(nextHouseAlertSlot({ lastSentAt: new Date("2026-12-26T09:30:00Z") }, now)?.toISOString(), "2026-12-26T10:30:00.000Z");
  assert.equal(nextHouseAlertSlot({ lastSentAt: new Date("2026-12-26T08:59:00Z") }, now), null);
  assert.equal(nextHouseAlertSlot({ sentDay: "2026-12-26", sentCount: 5 }, new Date("2026-12-26T20:59:59Z"))?.toISOString(), "2026-12-26T21:00:00.000Z");
  assert.equal(nextHouseAlertSlot({ sentDay: "2026-12-26", sentCount: 5 }, new Date("2026-12-26T21:00:00Z")), null);
  assert.equal(houseAlertRetryAt(1, now).toISOString(), "2026-12-26T10:01:00.000Z");
  assert.equal(houseAlertRetryAt(3, now).toISOString(), "2026-12-26T10:04:00.000Z");
});

test("bearer tokens are hashed and push endpoints/subscriptions are validated", () => {
  assert.equal(validHouseAlertToken(token), true);
  assert.equal(validHouseAlertToken("short"), false);
  assert.equal(houseAlertTokenHash(token), crypto.createHash("sha256").update(token).digest("hex"));
  assert.equal(houseRequestIdempotencyKey("same-key", "a".repeat(64)), `${"a".repeat(16)}_same-key`);
  assert.notEqual(houseRequestIdempotencyKey("same-key", "a".repeat(64)), houseRequestIdempotencyKey("same-key", "b".repeat(64)));
  assert.equal(validPushEndpoint("https://fcm.googleapis.com/fcm/send/abc"), "https://fcm.googleapis.com/fcm/send/abc");
  assert.equal(validPushEndpoint("https://evil.example/push"), "");
  assert.equal(validPushEndpoint("http://fcm.googleapis.com/fcm/send/abc"), "");
  assert.ok(normalizeHouseAlertPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } }));
  assert.equal(normalizeHouseAlertPushSubscription({ endpoint: "https://fcm.googleapis.com/fcm/send/abc", keys: { p256dh: "bad", auth: "bad" } }), null);
});

test("Web Push sends to one browser and only falls back after definitive failures", async () => {
  const subscriptions = ["a", "b"].map((id) => ({ endpoint: `https://fcm.googleapis.com/fcm/send/${id}`, keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } }));
  const sent: string[] = [];
  const disabled: string[] = [];
  const first = await sendHouseAlertPushToFirstAvailable(subscriptions, async (subscription) => { sent.push(subscription.endpoint); return { kind: "sent" }; }, async (subscription) => { disabled.push(subscription.endpoint); });
  assert.equal(first.kind, "sent");
  assert.deepEqual(sent, [subscriptions[0].endpoint]);
  sent.length = 0;
  const fallback = await sendHouseAlertPushToFirstAvailable(subscriptions, async (subscription) => { sent.push(subscription.endpoint); return sent.length === 1 ? { kind: "failed", status: 410 } : { kind: "sent" }; }, async (subscription) => { disabled.push(subscription.endpoint); });
  assert.equal(fallback.kind, "sent");
  assert.deepEqual(disabled, [subscriptions[0].endpoint]);
  sent.length = 0;
  const ambiguous = await sendHouseAlertPushToFirstAvailable(subscriptions, async (subscription) => { sent.push(subscription.endpoint); return { kind: "failed", status: 503 }; });
  assert.equal(ambiguous.status, 503);
  assert.deepEqual(sent, [subscriptions[0].endpoint]);
  assert.equal(houseAlertFailureAllowsFallback({ kind: "failed", status: 503 }), false);
  assert.equal(houseAlertFailureAllowsFallback({ kind: "failed", status: 429 }), false);
  assert.equal(houseAlertFailureAllowsFallback({ kind: "failed", status: 404 }), true);
  assert.equal(houseAlertPushTopic("had_123"), houseAlertPushTopic("had_123"));
  assert.match(houseAlertPushTopic("had_123"), /^[A-Za-z0-9_-]{32}$/);
});

test("SMS and WhatsApp hooks carry stable idempotency and desk-only alert copy", async () => {
  const input = { id: "had_123", to: "254712345678", listing: { id: listing.id!, listingCode: listing.listingCode, title: listing.title!, eldoretArea: listing.eldoretArea!, monthlyRentKes: listing.monthlyRentKes! }, token };
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", HOUSE_ALERT_WEBHOOK_ALLOWED_HOSTS: "hooks.example.com", HOUSE_ALERT_SMS_WEBHOOK_URL: "https://hooks.example.com/sms", HOUSE_ALERT_SMS_WEBHOOK_TOKEN: "sms-token" };
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  const fetchMock = (async (url: string | URL | Request, init?: RequestInit) => { calls.push({ url: String(url), init }); return new Response(JSON.stringify({ id: "provider-1" }), { status: 200 }); }) as typeof fetch;
  assert.equal(houseAlertChannelConfigured("sms", env), true);
  const sms = await sendHouseAlertHook("sms", input, fetchMock, env);
  assert.equal(sms.kind, "sent");
  assert.equal(sms.providerId, "provider-1");
  assert.equal(calls[0].url, "https://hooks.example.com/sms");
  assert.equal((calls[0].init?.headers as Record<string, string>)["Idempotency-Key"], "house-alert:had_123");
  const payload = JSON.parse(String(calls[0].init?.body));
  assert.equal(payload.to, "+254712345678");
  assert.equal(payload.listingUrl, "https://ambuanestrealty.co.ke/houses/?listing=lst_house_123");
  assert.equal(payload.deskPhone, "0722712935");
  assert.doesNotMatch(payload.message, /9597373|M-Pesa Till/);

  const cloud: NodeJS.ProcessEnv = { NODE_ENV: "test", WHATSAPP_CLOUD_ACCESS_TOKEN: "cloud-token", WHATSAPP_PHONE_NUMBER_ID: "123", HOUSE_ALERT_WHATSAPP_TEMPLATE: "house_match" };
  assert.equal(houseAlertChannelConfigured("whatsapp", cloud), true);
  const wa = await sendHouseAlertWhatsApp(input, fetchMock, cloud);
  assert.equal(wa.kind, "sent");
  assert.match(calls[1].url, /graph\.facebook\.com\/v21\.0\/123\/messages/);
  const waBody = JSON.parse(String(calls[1].init?.body));
  assert.equal(waBody.template.name, "house_match");
  assert.deepEqual(waBody.template.components[0].parameters.map((item: { text: string }) => item.text).slice(3), [payload.listingUrl, "0722712935", payload.manageUrl]);
});

test("WhatsApp STOP/PAUSE/START commands are explicit and case-insensitive", () => {
  assert.equal(houseAlertCommandStatus(" STOP! "), "unsubscribed");
  assert.equal(houseAlertCommandStatus("pause alerts"), "paused");
  assert.equal(houseAlertCommandStatus("START"), "active");
  assert.equal(houseAlertCommandStatus("I want to stop looking"), null);
});

test("both service workers display and route house alerts, and static script parses", async () => {
  const payload = houseAlertPushPayload({ id: listing.id!, title: listing.title!, eldoretArea: listing.eldoretArea!, monthlyRentKes: listing.monthlyRentKes! }, token);
  for (const file of ["public/sw.js", "www-site/sw.js"]) {
    const listeners: Record<string, (event: unknown) => void> = {};
    const shown: unknown[] = [];
    const opened: string[] = [];
    const requests: Array<{ url: string; init?: RequestInit }> = [];
    const cached: string[] = [];
    const self = {
      location: { origin: "https://portal.ambuanestrealty.co.ke", hostname: "portal.ambuanestrealty.co.ke" },
      addEventListener: (name: string, handler: (event: unknown) => void) => { listeners[name] = handler; },
      registration: { showNotification: async (...args: unknown[]) => { shown.push(args); } },
      clients: { openWindow: async (url: string) => { opened.push(url); } },
    };
    vm.runInNewContext(readFileSync(file, "utf8"), { self, URL, Response, Promise, caches: { open: async () => ({ put: async (key: string) => { cached.push(key); } }), match: async () => undefined }, fetch: async (url: string, init?: RequestInit) => { requests.push({ url, init }); return { ok: true, clone: () => ({}) }; } });
    let waiting: Promise<unknown> = Promise.resolve();
    listeners.push({ data: { json: () => payload }, waitUntil: (value: Promise<unknown>) => { waiting = value; } });
    await waiting;
    assert.equal(shown.length, 1, file);
    assert.deepEqual((shown[0] as Array<{ actions?: Array<{ action: string }> }>)[1].actions?.map((item) => item.action), ["pause", "unsubscribe"]);
    listeners.notificationclick({ action: "pause", notification: { data: payload.data, close: () => undefined }, waitUntil: (value: Promise<unknown>) => { waiting = value; } });
    await waiting;
    assert.equal(JSON.parse(String(requests[0].init?.body)).action, "pause");
    assert.equal(opened[0], payload.data.manageUrl);
    listeners.notificationclick({ action: "", notification: { data: payload.data, close: () => undefined }, waitUntil: (value: Promise<unknown>) => { waiting = value; } });
    await waiting;
    assert.equal(opened[1], payload.data.url);
    let navigation: Promise<unknown> = Promise.resolve();
    listeners.fetch({ request: { method: "GET", mode: "navigate", url: `https://portal.ambuanestrealty.co.ke/houses?alert_token=${token}` }, respondWith: (value: Promise<unknown>) => { navigation = value; } });
    await navigation;
    assert.deepEqual(cached, [], file);
    listeners.fetch({ request: { method: "GET", mode: "navigate", url: "https://portal.ambuanestrealty.co.ke/houses" }, respondWith: (value: Promise<unknown>) => { navigation = value; } });
    await navigation;
    await Promise.resolve();
    assert.deepEqual(cached, ["/houses"], file);
  }
  const html = readFileSync("www-site/houses/index.html", "utf8");
  const areaDefinitions = html.split("\n").filter((line) => /^    var (AREAS|REQUEST_AREAS) =/.test(line)).join("\n");
  const staticAreas = vm.runInNewContext(`${areaDefinitions}\n[AREAS, REQUEST_AREAS]`) as [string[], string[]];
  assert.deepEqual(Array.from(staticAreas[0]), [...HOUSE_REQUEST_AREA_OPTIONS]);
  assert.deepEqual(Array.from(staticAreas[1]), [...HOUSE_REQUEST_AREA_OPTIONS]);
  const script = /<script>([\s\S]*?)<\/script>/.exec(html)?.[1] ?? "";
  assert.ok(script);
  assert.doesNotThrow(() => new vm.Script(script));
  assert.match(html, /Iten Road/);
  assert.match(html, /name="alertOptIn"/);
  assert.match(html, /__all__/);
  assert.match(html, /All Areas/);
  assert.doesNotMatch(html, /9597373|M-Pesa Till/);
  const middleware = readFileSync("src/middleware.ts", "utf8");
  assert.match(middleware, /GET, POST, PATCH, DELETE, OPTIONS/);
  assert.match(middleware, /private, no-store/);
});

test("migration and bootstrap mirror retain durable dedupe and publication triggers", () => {
  const migration = readFileSync("drizzle/0027_house_match_alerts.sql", "utf8");
  const repair = readFileSync("drizzle/0028_house_alert_schema_repair.sql", "utf8");
  for (const text of [migration, repair, HOUSE_ALERT_DDL.join("\n")]) {
    assert.match(text, /uq_house_alert_delivery_client_listing/);
    assert.match(text, /trg_house_alert_listing/);
    assert.match(text, /trg_house_alert_agent/);
    assert.match(text, /alert_opt_in BOOLEAN NOT NULL DEFAULT FALSE/);
    assert.match(text, /chk_house_requests_alert_tags/);
  }
  for (const text of [repair, HOUSE_ALERT_DDL.join("\n")]) {
    assert.match(text, /preferred_areas TEXT\[\] NOT NULL DEFAULT/);
    assert.match(text, /CREATE TABLE IF NOT EXISTS house_alert_subscriptions/);
    assert.match(text, /CREATE TABLE IF NOT EXISTS house_alert_outbox/);
    assert.match(text, /CREATE TABLE IF NOT EXISTS house_alert_deliveries/);
    assert.match(text, /idx_house_alert_subscriptions_client/);
    assert.match(text, /idx_house_alert_outbox_pending/);
  }
  const bootstrap = readFileSync("src/db/bootstrap.ts", "utf8");
  assert.match(bootstrap, /for \(const statement of HOUSE_REQUEST_DDL\)/);
  assert.match(bootstrap, /for \(const statement of HOUSE_ALERT_DDL\)/);
  assert.match(bootstrap, /ensureHouseAlertSchema/);
  assert.match(readFileSync("src/instrumentation.ts", "utf8"), /ensureHouseAlertSchema\(\)/);
  assert.match(HOUSE_ALERT_SCHEMA_PROBE, /expected_triggers/);
  assert.match(HOUSE_REQUEST_DDL.join("\n"), /preferred_areas TEXT\[\] NOT NULL DEFAULT/);
});

test("Web Push + WhatsApp bind as one PostgreSQL text[] parameter, not a row", async () => {
  const query = new PgDialect().sqlToQuery(houseAlertChannelUnion(sql`ARRAY[]::text[]`, ["web_push", "whatsapp"]));
  assert.match(query.sql, /\$1::text\[\]/);
  assert.doesNotMatch(query.sql, /\(\$1, \$2\)/);
  assert.deepEqual(query.params, [["web_push", "whatsapp"]]);
  const reports: string[] = [];
  assert.equal(await tryHouseAlertRegistration(async () => { throw Object.assign(new Error("private provider detail"), { code: "503" }); }, (code) => reports.push(code)), null);
  assert.deepEqual(reports, ["503"]);
  assert.equal(await tryHouseAlertRegistration(async () => "registered"), "registered");
});

test("legacy preferredAreas remains accepted when selectedAreas is empty", () => {
  const result = normalize({ selectedAreas: [], preferredAreas: ["Capsoya", "Dupawa"] });
  assert.equal(result.ok, true);
  if (result.ok) assert.deepEqual(result.data.selectedAreas, ["Kapsoya", "Ndupawa"]);
});

// Opt-in integration: point this at a disposable PostgreSQL database, never production.
test("PostgreSQL lazily repairs missing schema and keeps requests when consent fails", { skip: !process.env.HOUSE_ALERT_TEST_DATABASE_URL, timeout: 60_000 }, async () => {
  process.env.DATABASE_URL = process.env.HOUSE_ALERT_TEST_DATABASE_URL!;
  process.env.DATABASE_SSL = "false";
  process.env.ADMIN_ACCESS_CODE ||= "ANR-TEST-ALERTS";
  const { ensureDatabaseReady, ensureHouseAlertSchema } = await import("../src/db/bootstrap");
  const { pool } = await import("../src/db");
  const { POST } = await import("../src/app/api/public/house-requests/route");
  const { GET, POST: alertPost } = await import("../src/app/api/public/house-alerts/route");
  const { NextRequest } = await import("next/server");
  const client = await pool.connect();
  const phones = ["254712345601", "254712345602", "254712345603", "254712345604"];
  const key = `alert-test-${crypto.randomUUID()}`;
  const failureKey = `alert-failure-${crypto.randomUUID()}`;
  const cleanup = async () => {
    await client.query("DROP TRIGGER IF EXISTS test_house_alert_fail ON house_alert_clients");
    await client.query("DROP FUNCTION IF EXISTS test_house_alert_fail()");
    await client.query("DELETE FROM house_requests WHERE client_phone = ANY($1::text[])", [phones]);
    await client.query("DELETE FROM house_alert_clients WHERE phone = ANY($1::text[])", [phones]);
  };
  const request = (body: Record<string, unknown>, idempotencyKey: string) => new NextRequest("https://ambuanestrealty.co.ke/api/public/house-requests", {
    method: "POST", headers: { "content-type": "application/json", origin: "https://ambuanestrealty.co.ke", "idempotency-key": idempotencyKey }, body: JSON.stringify(body),
  });
  try {
    await ensureDatabaseReady();
    await ensureHouseAlertSchema();
    await cleanup();
    await client.query("DROP TABLE IF EXISTS house_alert_subscriptions CASCADE");
    await client.query("DROP TABLE IF EXISTS house_alert_outbox CASCADE");
    await client.query("DROP TABLE IF EXISTS house_alert_deliveries CASCADE");
    await client.query("ALTER TABLE house_requests DROP COLUMN IF EXISTS preferred_areas CASCADE");
    await client.query("ALTER TABLE house_requests DROP COLUMN IF EXISTS alert_opt_in CASCADE");
    await client.query("ALTER TABLE house_requests DROP COLUMN IF EXISTS alert_channels CASCADE");
    await client.query("ALTER TABLE house_requests DROP COLUMN IF EXISTS alert_unit_tags CASCADE");
    process.env.HOUSE_ALERT_VAPID_PUBLIC_KEY = "invalid-key-must-not-block-request";
    process.env.HOUSE_ALERT_VAPID_PRIVATE_KEY = "invalid-key-must-not-block-request";

    const body = { clientPhone: "0712345601", unitType: "2BR", unitCategory: "2BR", unitTags: ["2BR"], selectedAreas: ["all"], maxBudgetKes: "15k", alertOptIn: true, alertChannels: ["web_push", "whatsapp"] };
    const response = await POST(request(body, key));
    assert.equal(response.status, 201, await response.clone().text());
    const data = await response.json();
    assert.deepEqual(data.selectedAreas, ["all"]);
    assert.equal(typeof data.alertToken, "string");
    const stored = await client.query("SELECT preferred_areas, alert_opt_in, alert_channels, alert_unit_tags FROM house_requests WHERE id = $1", [data.id]);
    assert.deepEqual(stored.rows[0], { preferred_areas: ["all"], alert_opt_in: true, alert_channels: ["web_push", "whatsapp"], alert_unit_tags: ["2BR"] });
    const consent = await client.query("SELECT channels FROM house_alert_clients WHERE phone = $1", [phones[0]]);
    assert.deepEqual(consent.rows[0].channels, ["web_push", "whatsapp"]);

    const replay = await POST(request(body, key));
    assert.equal(replay.status, 200);
    const replayData = await replay.json();
    assert.equal(replayData.id, data.id);
    assert.equal(replayData.idempotentReplay, true);
    assert.equal(typeof replayData.alertToken, "string");
    const merged = await POST(request({ ...body, alertChannels: ["sms"] }, `merge-${crypto.randomUUID()}`));
    assert.equal(merged.status, 201);
    assert.deepEqual((await client.query("SELECT channels FROM house_alert_clients WHERE phone = $1", [phones[0]])).rows[0].channels, ["web_push", "whatsapp", "sms"]);

    const subscription = { endpoint: `https://fcm.googleapis.com/fcm/send/${crypto.randomUUID()}`, keys: { p256dh: "A".repeat(87), auth: "B".repeat(22) } };
    const push = await alertPost(new NextRequest("https://ambuanestrealty.co.ke/api/public/house-alerts", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ token: data.alertToken, action: "subscribe", subscription }) }));
    assert.equal(push.status, 200, await push.clone().text());
    const pushRows = await client.query("SELECT endpoint FROM house_alert_subscriptions");
    assert.ok(pushRows.rows.some((row) => row.endpoint === subscription.endpoint));
    const prefs = await GET(new NextRequest(`https://ambuanestrealty.co.ke/api/public/house-alerts?token=${data.alertToken}`));
    assert.equal(prefs.status, 200);
    assert.equal((await prefs.json()).pushSubscriptions, 1);

    await client.query(`CREATE OR REPLACE FUNCTION test_house_alert_fail() RETURNS trigger AS $$ BEGIN IF NEW.phone = '254712345602' THEN RAISE EXCEPTION 'simulated alert provider failure' USING ERRCODE = 'P0001'; END IF; RETURN NEW; END; $$ LANGUAGE plpgsql`);
    await client.query("CREATE TRIGGER test_house_alert_fail BEFORE INSERT ON house_alert_clients FOR EACH ROW EXECUTE FUNCTION test_house_alert_fail()");
    const failureBody = { ...body, clientPhone: "0712345602" };
    const failure = await POST(request(failureBody, failureKey));
    assert.equal(failure.status, 201, await failure.clone().text());
    const failureData = await failure.json();
    assert.equal(failureData.alertRegistrationPending, true);
    assert.equal(failureData.alertToken, undefined);
    assert.equal((await client.query("SELECT id FROM house_requests WHERE id = $1", [failureData.id])).rowCount, 1);
    await client.query("DROP TRIGGER test_house_alert_fail ON house_alert_clients");
    const recovered = await POST(request(failureBody, failureKey));
    assert.equal(recovered.status, 200);
    assert.equal(typeof (await recovered.json()).alertToken, "string");

    const multi = await POST(request({ ...body, clientPhone: "0712345603", selectedAreas: ["Kapsoya", "Marura", "Ndupawa", "Teleview"], alertOptIn: false, alertChannels: [] }, `multi-${crypto.randomUUID()}`));
    assert.equal(multi.status, 201);
    const multiData = await multi.json();
    assert.deepEqual(multiData.selectedAreas, ["Kapsoya", "Marura", "Ndupawa", "Teleview"]);
    const single = await POST(request({ ...body, clientPhone: "0712345604", unitType: "single room", unitCategory: "single room", unitTags: [] }, `single-${crypto.randomUUID()}`));
    assert.equal(single.status, 400);
  } finally {
    delete process.env.HOUSE_ALERT_VAPID_PUBLIC_KEY;
    delete process.env.HOUSE_ALERT_VAPID_PRIVATE_KEY;
    await cleanup().catch(() => undefined);
    client.release();
    await pool.end();
  }
});
