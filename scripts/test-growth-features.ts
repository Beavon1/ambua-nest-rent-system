/**
 * Growth features & security hardening (migration 0026) — unit tests.
 * No database needed. Run: npm run test:growth
 *
 * Covers spec §5: shorthand budget parsing (8k, 15k), expanded category
 * normalization, the video-first publish/TikTok gate, strict TikTok URL
 * allowlisting, VERIFIED_SCOUTS authorization + contact redaction, freshness
 * buckets, HMAC phone hashing/redaction, and blacklist warn/block decisions
 * on house-request pitches.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import { parseShorthandBudgetKes, normalizeHouseRequestInput } from "../src/lib/marketplace/house-requests";
import {
  UNIT_CATEGORIES,
  categoryFromStorageUnitType,
  normalizeUnitCategory,
  toStorageUnitType,
} from "../src/lib/marketplace/unit-categories";
import { validateUnitCategory, validateUnitType } from "../src/lib/marketplace/policy";
import { matchesListingFilters, normalizeUnitTypeInput, parseListingFilters } from "../src/lib/marketplace/filters";
import { evaluateVideoFirstGate, detectVideoMagic, validateVideoDurationSeconds } from "../src/lib/marketplace/video-first";
import { planListingMedia } from "../src/lib/marketplace/listing-media";
import { validateTikTokUrlStrict, isStrictTikTokUrl } from "../src/lib/marketplace/tiktok";
import { canViewListingScope, normalizeVisibilityScope } from "../src/lib/marketplace/visibility";
import { redactDiscoverContacts } from "../src/lib/marketplace/dto";
import { computeFreshness, freshnessCutoff, isFreshListing } from "../src/lib/marketplace/freshness";
import { hmacPhone, phoneHmacEquals, serverPhoneHmac, verifyPhoneHmac } from "../src/lib/marketplace/phone-hmac";
import { decidePitchBlacklist } from "../src/lib/marketplace/trust";
import {
  MOVE_IN_CATEGORIES,
  MOVE_IN_SERVICE_SEEDS,
  normalizeMoveInCategory,
  validateMoveInServiceInput,
} from "../src/lib/marketplace/move-in-services";

const ROOT = path.resolve(__dirname, "..");
const VALID_TIKTOK_ID = "1234567890123456789";

// ---------------------------------------------------------------------------
// 1. Shorthand budget parsing
// ---------------------------------------------------------------------------

test("shorthand budgets: 8k / 15k / decimals / KES-prefixed / plain", () => {
  assert.equal(parseShorthandBudgetKes("8k"), 8000);
  assert.equal(parseShorthandBudgetKes("15k"), 15000);
  assert.equal(parseShorthandBudgetKes("15K"), 15000);
  assert.equal(parseShorthandBudgetKes("12.5k"), 12500);
  assert.equal(parseShorthandBudgetKes("KES 12,000"), 12000);
  assert.equal(parseShorthandBudgetKes("ksh 9000"), 9000);
  assert.equal(parseShorthandBudgetKes("12000"), 12000);
  assert.equal(parseShorthandBudgetKes(8000), 8000);
  assert.equal(parseShorthandBudgetKes(""), 0);
  assert.equal(parseShorthandBudgetKes(undefined), 0);
});

test("house-request normalization accepts shorthand budget + new categories", () => {
  const result = normalizeHouseRequestInput({
    clientName: "Jane",
    requesterPhone: "0712345678",
    unitType: "studio",
    area: "Langas",
    budgetMaxKes: "8k",
  });
  assert.equal(result.ok, true);
  if (result.ok) {
    assert.equal(result.data.budgetMaxKes, 8000);
    assert.equal(result.data.unitCategory, "STUDIO");
    assert.equal(result.data.unitType, "bedsitter");
    assert.equal(result.data.area, "Langas");
  }
  const ownCompound = normalizeHouseRequestInput({
    clientPhone: "0712345678",
    unitCategory: "OWN_COMPOUND",
    preferredAreas: ["Elgon View"],
    budget: "45k",
  });
  assert.equal(ownCompound.ok, true);
  if (ownCompound.ok) {
    assert.equal(ownCompound.data.unitCategory, "OWN_COMPOUND");
    assert.equal(ownCompound.data.budgetMaxKes, 45000);
  }
});

// ---------------------------------------------------------------------------
// 2. Expanded unit categories
// ---------------------------------------------------------------------------

test("category normalization covers BEDSITTER, STUDIO, 1BR-5BR, OWN_COMPOUND, SHOP, OTHER", () => {
  assert.deepEqual([...UNIT_CATEGORIES], ["BEDSITTER", "STUDIO", "1BR", "2BR", "3BR", "4BR", "5BR", "OWN_COMPOUND", "SHOP", "OTHER"]);
  assert.equal(normalizeUnitCategory("bedsitter"), "BEDSITTER");
  assert.equal(normalizeUnitCategory("Studio"), "STUDIO");
  assert.equal(normalizeUnitCategory("1 bedroom"), "1BR");
  assert.equal(normalizeUnitCategory("2BR"), "2BR");
  assert.equal(normalizeUnitCategory("3br_plus"), "3BR");
  assert.equal(normalizeUnitCategory("4-bedroom"), "4BR");
  assert.equal(normalizeUnitCategory("own compound"), "OWN_COMPOUND");
  assert.equal(normalizeUnitCategory("commercial_shop"), "SHOP");
  assert.equal(normalizeUnitCategory("duka"), "SHOP");
  assert.equal(normalizeUnitCategory("other"), "OTHER");
  assert.equal(normalizeUnitCategory("single room"), "");
  assert.equal(normalizeUnitCategory("mansion"), "");
});

test("category storage mapping stays backwards compatible with legacy values", () => {
  assert.equal(toStorageUnitType("BEDSITTER"), "bedsitter");
  assert.equal(toStorageUnitType("STUDIO"), "bedsitter");
  assert.equal(toStorageUnitType("1BR"), "1br");
  assert.equal(toStorageUnitType("4BR"), "3br_plus");
  assert.equal(toStorageUnitType("OWN_COMPOUND"), "3br_plus");
  assert.equal(toStorageUnitType("SHOP"), "commercial_shop");
  assert.equal(categoryFromStorageUnitType("3br_plus"), "3BR");
  assert.equal(categoryFromStorageUnitType("commercial_shop"), "SHOP");
  assert.equal(validateUnitCategory("4BR").ok, true);
  const studio = validateUnitType("studio");
  assert.equal(studio.ok, true);
  if (studio.ok) assert.equal(studio.unitCategory, "STUDIO");
  assert.equal(validateUnitType("single room").ok, false);
  assert.equal(normalizeUnitTypeInput("studio"), "bedsitter");
  assert.equal(normalizeUnitTypeInput("4 bedroom"), "3br_plus");
  assert.equal(normalizeUnitTypeInput("own compound"), "3br_plus");
});

// ---------------------------------------------------------------------------
// 3. Video-first gate
// ---------------------------------------------------------------------------

test("video-first gate allows direct TikTok publishing (and drafts), blocks no-walkthrough publishing", async () => {
  const tiktokOnly = { videoUrl: "", tiktokVideoId: VALID_TIKTOK_ID, tiktokVideoUrl: `https://www.tiktok.com/@user/video/${VALID_TIKTOK_ID}` };
  // A valid TikTok link alone satisfies the gate for every account — no
  // uploaded MP4 and no R2 storage are required.
  assert.deepEqual(evaluateVideoFirstGate({ ...tiktokOnly, uploadedVideoVerified: false }), { allowed: true, mode: "publish" });
  assert.deepEqual(evaluateVideoFirstGate({ ...tiktokOnly, draft: true }), { allowed: true, mode: "draft" });
  assert.equal(evaluateVideoFirstGate({ videoUrl: "https://media.example/v.mp4", uploadedVideoVerified: true }).allowed, true);
  assert.equal(evaluateVideoFirstGate({ videoUrl: "https://media.example/v.mp4", uploadedVideoVerified: false }).allowed, false);
  assert.equal(evaluateVideoFirstGate({}).allowed, false);

  const tiktokDirect = await planListingMedia(
    { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null },
    { videoUrl: "", tiktokVideoUrl: `https://www.tiktok.com/@user/video/${VALID_TIKTOK_ID}` },
    fetch,
    { requireUploadedVideo: true }
  );
  assert.equal(tiktokDirect.ok, true, "TikTok-only media passes even with the legacy gate flag set");
  if (tiktokDirect.ok) {
    assert.equal(tiktokDirect.patch.videoUrl, "", "videoUrl stays empty for a direct TikTok walkthrough");
    assert.equal(tiktokDirect.patch.tiktokVideoId, VALID_TIKTOK_ID);
  }

  const blocked = await planListingMedia(
    { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null },
    { videoUrl: "", tiktokVideoUrl: "" },
    fetch,
    { requireUploadedVideo: true }
  );
  assert.equal(blocked.ok, false);
  if (!blocked.ok) assert.equal(blocked.code, "VIDEO_FIRST_REQUIRED");

  const draft = await planListingMedia(
    { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null },
    { videoUrl: "", tiktokVideoUrl: "" },
    fetch,
    { allowDraft: true }
  );
  assert.equal(draft.ok, true);

  // Legacy planner default (no gate flag) still accepts TikTok-only media,
  // and scout_only TikTok accounts keep their existing pathway.
  const legacy = await planListingMedia(
    { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null },
    { videoUrl: "", tiktokVideoUrl: `https://www.tiktok.com/@user/video/${VALID_TIKTOK_ID}` },
    fetch,
    { tiktokOnly: true }
  );
  assert.equal(legacy.ok, true);
});

test("upload integrity: magic bytes + duration cap", () => {
  const ftyp = (brand: string) => new Uint8Array([0, 0, 0, 24, ...[...`ftyp${brand}`].map((c) => c.charCodeAt(0))]);
  assert.equal(detectVideoMagic(ftyp("isom")), "mp4");
  assert.equal(detectVideoMagic(ftyp("qt  ")), "mov");
  assert.equal(detectVideoMagic(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0, 0, 0, 0])), "webm");
  assert.equal(detectVideoMagic(new Uint8Array([0x4d, 0x5a, 0x90, 0, 0, 0, 0, 0])), null); // MZ executable
  assert.equal(detectVideoMagic(new TextEncoder().encode("<html>nope")), null);
  assert.equal(validateVideoDurationSeconds(45).ok, true);
  assert.equal(validateVideoDurationSeconds(301).ok, false);
  assert.equal(validateVideoDurationSeconds(null).ok, true);
});

// ---------------------------------------------------------------------------
// 4. Strict TikTok URL validation
// ---------------------------------------------------------------------------

test("strict TikTok URLs: https + allowlisted hosts only", () => {
  assert.equal(isStrictTikTokUrl(`https://www.tiktok.com/@ambuanestrealty/video/${VALID_TIKTOK_ID}`), true);
  assert.equal(isStrictTikTokUrl("https://vm.tiktok.com/ZM8abc123/"), true);
  assert.equal(isStrictTikTokUrl(`http://www.tiktok.com/@user/video/${VALID_TIKTOK_ID}`), false);
  assert.equal(isStrictTikTokUrl("javascript:alert(1)"), false);
  assert.equal(isStrictTikTokUrl("data:text/html;base64,PHNjcmlwdD4="), false);
  assert.equal(isStrictTikTokUrl(`https://www.tiktok.com.evil.com/@user/video/${VALID_TIKTOK_ID}`), false);
  assert.equal(isStrictTikTokUrl(`https://evil-tiktok.com/@user/video/${VALID_TIKTOK_ID}`), false);
  assert.equal(isStrictTikTokUrl(`https://www.tiktok.com@evil.com/@user/video/${VALID_TIKTOK_ID}`), false);
  assert.equal(isStrictTikTokUrl("https://www.tiktok.com/@user"), false);
  assert.equal(validateTikTokUrlStrict(`https://www.tiktok.com/@user/video/${VALID_TIKTOK_ID}`).ok, true);
});

// ---------------------------------------------------------------------------
// 5. VERIFIED_SCOUTS authorization + redaction
// ---------------------------------------------------------------------------

test("visibility scopes: PUBLIC open, VERIFIED_SCOUTS scout-gated, PRIVATE owner-only", () => {
  const anonymous = { isOwner: false, isPlatformAdmin: false, isVerifiedScout: false };
  const scout = { ...anonymous, isVerifiedScout: true };
  const owner = { ...anonymous, isOwner: true };
  assert.equal(canViewListingScope("PUBLIC", anonymous), true);
  assert.equal(canViewListingScope("VERIFIED_SCOUTS", anonymous), false);
  assert.equal(canViewListingScope("VERIFIED_SCOUTS", scout), true);
  assert.equal(canViewListingScope("VERIFIED_SCOUTS", owner), true);
  assert.equal(canViewListingScope("PRIVATE", scout), false);
  assert.equal(canViewListingScope("PRIVATE", owner), true);
  assert.equal(canViewListingScope("PRIVATE", { ...anonymous, isPlatformAdmin: true }), true);
  assert.equal(normalizeVisibilityScope("nonsense"), "PUBLIC");
  assert.equal(normalizeVisibilityScope(""), "PUBLIC");
});

test("discover redaction strips every raw phone from the DTO", () => {
  const dto = {
    id: "lst1",
    listingCode: "ANR-ELD-001",
    visibilityScope: "VERIFIED_SCOUTS",
    callPhone: "254700000001",
    agent: { id: "a1", name: "Scout", phone: "254700000002", whatsappPhone: "254700000003" },
  };
  const redacted = redactDiscoverContacts(dto);
  const serialised = JSON.stringify(redacted);
  assert.ok(!serialised.includes("254700000001"), "listing callPhone must not leak");
  assert.ok(!serialised.includes("254700000002"), "agent phone must not leak");
  assert.ok(!serialised.includes("254700000003"), "agent WhatsApp must not leak");
  assert.equal(redacted.agent.name, "Scout");
  assert.equal(dto.agent.phone, "254700000002", "original DTO untouched");
});

// ---------------------------------------------------------------------------
// 6. Freshness buckets + filters
// ---------------------------------------------------------------------------

test("freshness buckets: today, Xd ago, needs re-check after 14 days", () => {
  const now = new Date("2026-12-26T12:00:00Z");
  const daysAgo = (d: number) => new Date(now.getTime() - d * 86_400_000);
  assert.deepEqual(
    (() => { const f = computeFreshness(daysAgo(0), now); return [f.bucket, f.label, f.isFresh]; })(),
    ["VERIFIED_TODAY", "Verified today", true]
  );
  assert.equal(computeFreshness(daysAgo(1), now).label, "Verified 1d ago");
  assert.equal(computeFreshness(daysAgo(13), now).label, "Verified 13d ago");
  assert.equal(computeFreshness(daysAgo(13), now).isFresh, true);
  assert.equal(computeFreshness(daysAgo(14), now).bucket, "NEEDS_RECHECK");
  assert.equal(computeFreshness(daysAgo(14), now).label, "Needs re-check");
  assert.equal(computeFreshness(daysAgo(45), now).isFresh, false);
  assert.equal(computeFreshness(null, now).bucket, "UNKNOWN");
  assert.equal(isFreshListing(daysAgo(3), now), true);
  assert.equal(isFreshListing(daysAgo(20), now), false);
  assert.ok(freshnessCutoff(now).getTime() < now.getTime());
});

test("listing filters parse freshOnly / sort / category and apply freshness", () => {
  const filters = parseListingFilters(new URLSearchParams("freshOnly=1&sort=freshness&category=STUDIO&type=studio"));
  assert.equal(filters.freshOnly, true);
  assert.equal(filters.sort, "freshness");
  assert.equal(filters.unitCategory, "STUDIO");
  const old = new Date(Date.now() - 20 * 86_400_000).toISOString();
  const fresh = new Date().toISOString();
  const base = { listingCode: "ANR-ELD-001", unitType: "bedsitter", unitCategory: "STUDIO", eldoretArea: "Langas", monthlyRentKes: 8000, availabilityStatus: "available" };
  assert.equal(matchesListingFilters({ ...base, lastVerifiedAt: old }, { freshOnly: true }), false);
  assert.equal(matchesListingFilters({ ...base, lastVerifiedAt: fresh }, { freshOnly: true, unitCategory: "STUDIO" }), true);
  assert.equal(matchesListingFilters({ ...base, lastVerifiedAt: fresh }, { unitCategory: "1BR" }), false);
});

// ---------------------------------------------------------------------------
// 7. HMAC phone hashing
// ---------------------------------------------------------------------------

test("phone HMAC is keyed, deterministic and constant-time comparable", () => {
  const secret = "test-phone-hmac-secret";
  const a = hmacPhone("0712 345 678", secret);
  const b = hmacPhone("+254712345678", secret);
  assert.equal(a, b, "same number in any notation hashes identically");
  assert.match(a, /^[0-9a-f]{64}$/);
  assert.notEqual(a, hmacPhone("0712345679", secret));
  assert.notEqual(a, hmacPhone("0712345678", "different-secret"));
  assert.equal(verifyPhoneHmac("0712345678", a, secret), true);
  assert.equal(verifyPhoneHmac("0712345679", a, secret), false);
  assert.equal(phoneHmacEquals(a, a), true);
  assert.equal(phoneHmacEquals(a, a.slice(0, 32)), false);
  assert.equal(hmacPhone("not-a-phone", secret), "");
});

test("server phone HMAC resolves its secret from the environment", () => {
  const previous = process.env.PHONE_HMAC_SECRET;
  process.env.PHONE_HMAC_SECRET = "env-secret-for-test";
  try {
    assert.equal(serverPhoneHmac("0712345678"), hmacPhone("0712345678", "env-secret-for-test"));
    assert.equal(verifyPhoneHmac("0712345678", serverPhoneHmac("0712345678")), true);
  } finally {
    if (previous === undefined) delete process.env.PHONE_HMAC_SECRET;
    else process.env.PHONE_HMAC_SECRET = previous;
  }
});

// ---------------------------------------------------------------------------
// 8. Blacklist pitch decisions
// ---------------------------------------------------------------------------

test("pitch blacklist: ACTIVE blocks, PENDING_REVIEW/DISPUTED warn, cleared allows", () => {
  assert.equal(decidePitchBlacklist(["ACTIVE"]).action, "block");
  assert.equal(decidePitchBlacklist(["PENDING_REVIEW", "ACTIVE"]).action, "block");
  assert.equal(decidePitchBlacklist(["PENDING_REVIEW"]).action, "warn");
  assert.equal(decidePitchBlacklist(["DISPUTED"]).action, "warn");
  assert.equal(decidePitchBlacklist(["DISPUTED"]).blocking, false);
  assert.equal(decidePitchBlacklist([]).action, "allow");
  assert.equal(decidePitchBlacklist(["CLEARED"]).action, "allow");
});

// ---------------------------------------------------------------------------
// 9. Move-in services
// ---------------------------------------------------------------------------

test("move-in services: categories, validation, seeds cover every category", () => {
  assert.deepEqual([...MOVE_IN_CATEGORIES], ["MOVERS", "CLEANING", "GAS_WATER", "PEST_CONTROL", "WIFI_CCTV"]);
  assert.equal(normalizeMoveInCategory("movers"), "MOVERS");
  assert.equal(normalizeMoveInCategory("gas & water"), "GAS_WATER");
  assert.equal(normalizeMoveInCategory("wifi"), "WIFI_CCTV");
  assert.equal(normalizeMoveInCategory("plumbing"), "");

  const ok = validateMoveInServiceInput({
    name: "Eldoret Family Movers",
    category: "MOVERS",
    phone: "0712 345 678",
    areaCoverage: "Langas, Pioneer",
    pricingNote: "From KES 3,000",
    verified: true,
  });
  assert.equal(ok.ok, true);
  if (ok.ok) {
    assert.equal(ok.value.phone, "254712345678");
    assert.equal(ok.value.verified, true);
    assert.equal(ok.value.active, true);
  }
  assert.equal(validateMoveInServiceInput({ name: "X", category: "MOVERS" }).ok, false);
  assert.equal(validateMoveInServiceInput({ name: "Valid Name", category: "PLUMBING" }).ok, false);
  assert.equal(validateMoveInServiceInput({ name: "Valid Name", category: "MOVERS", phone: "123" }).ok, false);

  for (const category of MOVE_IN_CATEGORIES) {
    assert.ok(MOVE_IN_SERVICE_SEEDS.some((seed) => seed.category === category), `seed exists for ${category}`);
  }
});

// ---------------------------------------------------------------------------
// 10. DDL + endpoint wiring guards
// ---------------------------------------------------------------------------

test("migration 0026 + bootstrap carry the growth DDL and version bump", () => {
  const sql = readFileSync(path.join(ROOT, "drizzle", "0026_growth_features.sql"), "utf8");
  for (const needle of [
    "house_request_pitches",
    "move_in_services",
    "phone_hmac",
    "last_verified_at",
    "visibility_scope",
    "media_kind",
    "unit_category",
    "CREATE TABLE IF NOT EXISTS house_request_pitches",
    "CREATE TABLE IF NOT EXISTS move_in_services",
  ]) {
    assert.ok(sql.includes(needle), `0026 must mention ${needle}`);
  }
  assert.equal((sql.match(/^CREATE\s+TABLE\s+"|CREATE\s+(?:UNIQUE\s+)?INDEX\s+"/gim) ?? []).length, 0, "no bare CREATE TABLE/INDEX in 0026");

  const bootstrap = readFileSync(path.join(ROOT, "src", "db", "bootstrap.ts"), "utf8");
  assert.match(bootstrap, /BOOTSTRAP_VERSION = "2026-12-(26|27)\.\d+"/);
  assert.ok(bootstrap.includes("house_request_pitches"));
  assert.ok(bootstrap.includes("move_in_services"));
  assert.ok(bootstrap.includes("phone_hmac"));

  const output = execFileSync(process.execPath, [path.join(ROOT, "scripts", "check-ddl-idempotency.mjs")], { cwd: ROOT, encoding: "utf8" });
  assert.match(output, /DDL idempotency check passed/);
});

test("pitch + discover endpoints enforce server-side guards", () => {
  const pitches = readFileSync(path.join(ROOT, "src/app/api/house-requests/[id]/pitches/route.ts"), "utf8");
  assert.ok(pitches.includes("CLIENT_BLACKLISTED"), "ACTIVE blacklist hard-blocks pitches");
  assert.ok(pitches.includes("house_request.pitch"), "pitches are audit-logged");
  assert.ok(pitches.includes("checkRateLimit"), "pitches are rate-limited");
  assert.ok(pitches.includes("Idempotency-Key") || pitches.includes("idempotency-key"), "pitches honour idempotency keys");

  const discover = readFileSync(path.join(ROOT, "src/app/api/marketplace/discover/route.ts"), "utf8");
  assert.ok(discover.includes("verificationStatus === \"verified\""), "discover requires verified scouts server-side");

  const requests = readFileSync(path.join(ROOT, "src/app/api/house-requests/route.ts"), "utf8");
  assert.ok(requests.includes("serverPhoneHmac"), "house requests store phone HMACs");
  assert.ok(requests.includes("house_request.create"), "house request creation is audit-logged");
});
