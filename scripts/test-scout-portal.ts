/**
 * Scout Portal + Anti-Scam Audit Gate tests. No database or network is needed.
 * Run: npm run test:scout
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import path from "node:path";
import { parseScoutRegistration } from "../src/lib/marketplace/scout-registration";
import {
  evaluateListingAudit,
  fetchTikTokOEmbed,
  type AuditAgent,
  type AuditListing,
  type ListingAuditInput,
} from "../src/lib/marketplace/tiktok-audit";
import { buildPhoneHistoryEntry } from "../src/lib/marketplace/phone-history";
import { planListingMedia } from "../src/lib/marketplace/listing-media";
import { listingInputSchema, listingPatchSchema } from "../src/lib/marketplace/listing-input";
import {
  LISTING_LANDMARK_HELPER,
  LISTING_LANDMARK_LABEL,
  LISTING_LANDMARK_PLACEHOLDER,
  LISTING_TITLE_LABEL,
  LISTING_TITLE_PLACEHOLDER,
  MAX_VIEWING_FEE_KES,
  VIEWING_FEE_FIELD,
  VIEWING_FEE_HELPER,
  VIEWING_FEE_LABEL,
  VIEWING_FEE_PLACEHOLDER,
  formatViewingFeeNotice,
  parseViewingFeeKes,
} from "../src/lib/marketplace/listing-copy";
import {
  extractApproximateLandmark,
  formatListingLocation,
  isCompleteApproximateLocation,
} from "../src/lib/marketplace/location";
import {
  CAPTION_AUTOFILL_BANNER,
  CAPTION_AUTOFILL_BUTTON,
  CAPTION_MISSING_RENT_LABEL,
  buildCaptionAutoFillPatch,
  cleanTikTokCaptionText,
  extractTikTokUrlFromText,
  findCaptionEstate,
  mergeParsedCaptions,
  parseTikTokCaption,
  parseTikTokShareParams,
} from "../src/lib/marketplace/caption-parser";
import {
  resolveTikTokCaptionPreview,
  TikTokCaptionPreviewError,
} from "../src/lib/marketplace/caption-preview";
import type { ActorContext } from "../src/lib/rbac";
import { canManageListing } from "../src/lib/marketplace/policy";
import { adminMarketplaceAgentDto, marketplaceAgentDto } from "../src/lib/marketplace/dto";
import { normalizeKenyanPhone } from "../src/lib/phone";
import { readdirSync, statSync } from "node:fs";
import crypto from "node:crypto";

const ROOT = path.resolve(__dirname, "..");
const VIDEO_ID = "7312345678901234567";
const VIDEO_URL = `https://www.tiktok.com/@ambuanestrealty/video/${VIDEO_ID}`;
const NOW = new Date("2026-12-25T12:00:00.000Z");

function agent(overrides: Partial<AuditAgent> = {}): AuditAgent {
  return {
    id: "scout-1",
    accountType: "scout_only",
    verificationStatus: "verified",
    trustedBypass: false,
    tiktokHandle: "ambuanestrealty",
    primaryCounty: "Uasin Gishu",
    primaryCity: "Eldoret",
    operatingEstates: ["Langas"],
    approvedListingsCount: 5,
    ...overrides,
  };
}

function listing(overrides: Partial<AuditListing> = {}): AuditListing {
  return {
    id: "listing-1",
    agentId: "scout-1",
    title: "Bright 1BR in Langas",
    description: "Genuine unit with water and parking",
    unitType: "1br",
    eldoretArea: "Langas",
    county: "Uasin Gishu",
    city: "Eldoret",
    monthlyRentKes: 12000,
    tiktokVideoId: VIDEO_ID,
    tiktokVideoUrl: VIDEO_URL,
    ...overrides,
  };
}

function input(overrides: Partial<ListingAuditInput> = {}): ListingAuditInput {
  return {
    agent: agent(),
    listing: listing(),
    oembed: { author_unique_id: "ambuanestrealty", author_nickname: "Ambua Nest", title: "Langas 1BR tour" },
    videoExists: true,
    now: NOW,
    ...overrides,
  };
}

function codes(result: ReturnType<typeof evaluateListingAudit>): string[] {
  return result.allFlags.map((flag) => flag.code);
}

test("scout registration validates identity, defaults, terms and TikTok handle", () => {
  const parsed = parseScoutRegistration({
    fullName: "  Jane Wanjiru  ",
    callPhone: "0712 345 678",
    whatsappNumber: "+254 712 345 678",
    tiktokHandle: "@jane.eldoret",
    estates: ["Langas", "langas", "Kapsoya"],
    termsAccepted: true,
  }, NOW);
  assert.equal(parsed.success, true);
  if (parsed.success) {
    assert.equal(parsed.data.fullName, "Jane Wanjiru");
    assert.equal(parsed.data.callPhone, "254712345678");
    assert.equal(parsed.data.whatsappPhone, "254712345678");
    assert.equal(parsed.data.primaryCounty, "Uasin Gishu");
    assert.equal(parsed.data.primaryCity, "Eldoret");
    assert.deepEqual(parsed.data.estates, ["Langas", "Kapsoya"]);
    assert.equal(parsed.data.tiktokHandle, "jane.eldoret");
    assert.equal(parsed.data.termsAcceptedAt.toISOString(), NOW.toISOString());
  }
  assert.equal(parseScoutRegistration({ fullName: "Jane", callPhone: "0712345678", tiktokHandle: "jane", estates: ["Langas"] }).success, false);
  assert.equal(parseScoutRegistration({ fullName: "Jane", callPhone: "0712345678", tiktokHandle: "bad handle!", estates: ["Langas"], termsAccepted: true }).success, false);
  assert.equal(parseScoutRegistration({ fullName: "Jane", callPhone: "0712345678", tiktokHandle: "jane", estates: ["Langas"], termsAccepted: true, website: "bot" }).success, false);
});

test("agent DTOs hide access-code hashes and keep trust admin-only", () => {
  const row = {
    id: "agent-1",
    fullName: "Test Scout",
    scoutAccessCodeHash: "secret-hash",
    trustedBypass: true,
  } as unknown as Parameters<typeof marketplaceAgentDto>[0];
  const publicDto = marketplaceAgentDto(row);
  const adminDto = adminMarketplaceAgentDto(row);
  assert.equal("scoutAccessCodeHash" in publicDto, false);
  assert.equal("trustedBypass" in publicDto, false);
  assert.equal("scoutAccessCodeHash" in adminDto, false);
  assert.equal(adminDto.trustedBypass, true);
});

function scoutActor(role: ActorContext["role"]): ActorContext {
  return {
    authenticated: true,
    role,
    agencyId: "agency-1",
    userId: role === "scout_only" ? "scout-1" : "user-1",
    staffRole: "",
    agencyExplicit: true,
    landlordName: role === "landlord" ? "Landlord" : "",
    caretakerName: role === "caretaker" ? "Caretaker" : "",
    tenantId: role === "tenant" ? "tenant-1" : "",
    actorName: "Test User",
    sessionId: "session-1",
    expiresAt: NOW.toISOString(),
  };
}

test("scout_only is denied by default and can only opt into Scout APIs", async () => {
  process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:5432/test";
  const { requireActorScope, requireRoles } = await import("../src/lib/rbac");
  const scout = scoutActor("scout_only");
  assert.equal(requireActorScope(scout)?.status, 403);
  assert.equal(requireRoles(scout, ["admin", "landlord"], "view landlord ledgers")?.status, 403);
  assert.equal(requireRoles(scout, ["scout_only"], "use Scout Portal"), null);
  assert.equal(requireActorScope(scoutActor("admin")), null);
  assert.equal(canManageListing({ agentId: "scout-1", isPlatformAdmin: false }, { agentId: "scout-1" }), true);
  assert.equal(canManageListing({ agentId: "scout-1", isPlatformAdmin: false }, { agentId: "scout-2" }), false);
});

test("oEmbed metadata is fetched only from the allowlisted TikTok endpoint", async () => {
  const calls: string[] = [];
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    calls.push(url);
    assert.equal(new URL(url).hostname, "www.tiktok.com");
    assert.match(url, /\/oembed\?url=/);
    return new Response(JSON.stringify({ author_unique_id: "ambuanestrealty", author_nickname: "Ambua Nest", title: "Langas tour" }), { status: 200, headers: { "Content-Type": "application/json" } });
  };
  const metadata = await fetchTikTokOEmbed(VIDEO_URL, fakeFetch);
  assert.equal(metadata.authorHandle, "ambuanestrealty");
  assert.equal(calls.length, 1);
  await assert.rejects(() => fetchTikTokOEmbed("https://evil.example.com/video/7312345678901234567", fakeFetch), /allowlisted|TikTok/i);
});

test("oEmbed handle mismatch is held for review and bypassed only with trust", () => {
  const mismatch = evaluateListingAudit(input({ oembed: { author_unique_id: "someoneelse", title: "Other page" } }));
  assert.equal(mismatch.auditStatus, "flagged_review");
  assert.ok(codes(mismatch).includes("handle_mismatch"));
  const trusted = evaluateListingAudit(input({ agent: agent({ trustedBypass: true }), oembed: { author_unique_id: "someoneelse", title: "Other page" } }));
  assert.equal(trusted.auditStatus, "clean");
  assert.ok(trusted.bypassedFlags.some((flag) => flag.code === "handle_mismatch"));
});

test("cross-agent duplicate video IDs are hard blocks", () => {
  const result = evaluateListingAudit(input({ duplicates: [{ listingId: "listing-2", agentId: "scout-2" }] }));
  assert.equal(result.auditStatus, "blocked");
  assert.ok(codes(result).includes("duplicate_video_id_conflict"));
  const trusted = evaluateListingAudit(input({ agent: agent({ trustedBypass: true }), duplicates: [{ listingId: "listing-2", agentId: "scout-2" }] }));
  assert.equal(trusted.auditStatus, "blocked");
});

test("exact denylist and impersonator variants are blocked; fuzzy variants need review", () => {
  const exact = evaluateListingAudit(input({ oembed: { author_unique_id: "cribhunterseldoret", author_nickname: "Crib Hunters Eldoret" } }));
  assert.equal(exact.auditStatus, "blocked");
  assert.ok(codes(exact).includes("denylist_hit"));
  const fuzzy = evaluateListingAudit(input({ oembed: { author_unique_id: "cribhunterseldore", author_nickname: "Crib Hunters Eldore" } }));
  assert.equal(fuzzy.auditStatus, "flagged_review");
  assert.ok(codes(fuzzy).some((code) => code === "impersonator_fuzzy"));
  const trustedExact = evaluateListingAudit(input({ agent: agent({ trustedBypass: true }), oembed: { author_unique_id: "cribhunterseldoret" } }));
  assert.equal(trustedExact.auditStatus, "blocked");
});

test("empty stored denylist overrides retain the built-in anti-scam blocks", () => {
  const result = evaluateListingAudit(input({
    config: { denylistHandles: [], denylistNames: [] },
    oembed: { author_unique_id: "cribhunterseldoret", author_nickname: "Crib Hunters Eldoret" },
  }));
  assert.equal(result.auditStatus, "blocked");
  assert.ok(codes(result).includes("denylist_hit"));
});

test("legacy R2 policy skips still block missing and suspended accounts", () => {
  const missing = evaluateListingAudit({ ...input(), agent: null as unknown as AuditAgent, skipPolicy: true });
  assert.equal(missing.auditStatus, "blocked");
  assert.ok(codes(missing).includes("agent_missing"));
  const suspended = evaluateListingAudit(input({ agent: agent({ verificationStatus: "suspended" }), skipPolicy: true }));
  assert.equal(suspended.auditStatus, "blocked");
  assert.ok(codes(suspended).includes("suspended_account"));
});

test("out-of-county and multi-county locations are review flags", () => {
  const outside = evaluateListingAudit(input({ listing: listing({ county: "Nakuru" }) }));
  assert.equal(outside.auditStatus, "flagged_review");
  assert.ok(codes(outside).includes("out_of_county"));
  const multi = evaluateListingAudit(input({ listing: listing({ county: "Uasin Gishu, Nakuru" }) }));
  assert.ok(codes(multi).includes("multi_county_spam"));
  const trusted = evaluateListingAudit(input({ agent: agent({ trustedBypass: true }), listing: listing({ county: "Nakuru" }) }));
  assert.equal(trusted.auditStatus, "clean");
});

test("unit-type rent anomalies and first-post probation are review flags", () => {
  const price = evaluateListingAudit(input({ listing: listing({ monthlyRentKes: 999999 }) }));
  assert.ok(codes(price).includes("price_outlier"));
  assert.equal(price.auditStatus, "flagged_review");
  const probation = evaluateListingAudit(input({ agent: agent({ approvedListingsCount: 0 }) }));
  assert.ok(codes(probation).includes("first_post_probation"));
  assert.equal(probation.auditStatus, "flagged_review");
  const trusted = evaluateListingAudit(input({ agent: agent({ trustedBypass: true, approvedListingsCount: 0 }), listing: listing({ monthlyRentKes: 999999 }) }));
  assert.equal(trusted.auditStatus, "clean");
});

test("trusted bypass never suppresses suspended, dead URL or denylist hard blocks", () => {
  const suspended = evaluateListingAudit(input({ agent: agent({ trustedBypass: true, verificationStatus: "suspended" }) }));
  assert.equal(suspended.auditStatus, "blocked");
  assert.ok(codes(suspended).includes("suspended_account"));
  const dead = evaluateListingAudit(input({ agent: agent({ trustedBypass: true }), oembed: null, videoExists: false, oembedError: "Video not found" }));
  assert.equal(dead.auditStatus, "blocked");
  assert.ok(codes(dead).includes("unresolvable_url"));
});

test("phone history records every real change and rapid/inquiry edits are flagged", () => {
  const entry = buildPhoneHistoryEntry({ listingId: "listing-1", agentId: "scout-1", phoneType: "call", oldPhone: "254712345678", newPhone: "254798765432", changedBy: "scout-1", source: "scout", changedAt: NOW });
  assert.ok(entry);
  assert.equal(entry?.oldPhone, "254712345678");
  assert.equal(buildPhoneHistoryEntry({ listingId: "listing-1", agentId: "scout-1", phoneType: "call", oldPhone: "0712 345 678", newPhone: "+254 712 345 678", changedBy: "scout-1", source: "scout" }), null);
  const changes = [
    { oldPhone: "254712345678", newPhone: "254798765432", changedAt: NOW.toISOString(), source: "scout" },
    { oldPhone: "254798765432", newPhone: "254700000000", changedAt: new Date(NOW.getTime() - 86400000).toISOString(), source: "whatsapp_inquiry" },
  ];
  const result = evaluateListingAudit(input({ phoneChanges: changes, postInquiryPhoneChange: true }));
  assert.ok(codes(result).includes("rapid_phone_changes"));
  assert.ok(codes(result).includes("post_inquiry_phone_swap"));
});

test("trusted bypass never suppresses phone-change review evidence", () => {
  const result = evaluateListingAudit(input({
    agent: agent({ trustedBypass: true }),
    phoneChanges: [
      { oldPhone: "254712345678", newPhone: "254798765432", changedAt: NOW.toISOString(), source: "whatsapp_inquiry" },
      { oldPhone: "254798765432", newPhone: "254700000000", changedAt: NOW.toISOString(), source: "scout" },
    ],
  }));
  assert.equal(result.auditStatus, "flagged_review");
  assert.ok(codes(result).includes("rapid_phone_changes"));
  assert.ok(codes(result).includes("post_inquiry_phone_swap"));
  assert.equal(result.bypassedFlags.some((flag) => flag.code === "post_inquiry_phone_swap"), false);
});

test("PATCH semantics never apply CREATE defaults to omitted fields", () => {
  assert.deepEqual(listingPatchSchema.parse({}), {});
  assert.deepEqual(listingPatchSchema.parse({ callPhone: "0712345678" }), { callPhone: "0712345678" });
  assert.deepEqual(listingPatchSchema.parse({ action: undefined }), {});
});

test("scout media planner rejects R2 uploads and preserves the TikTok-only rule", async () => {
  const current = { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null };
  const rejected = await planListingMedia(current, { videoUrl: "https://cdn.example.com/video.mp4" }, fetch, { tiktokOnly: true });
  assert.equal(rejected.ok, false);
  if (!rejected.ok) assert.equal(rejected.code, "SCOUT_R2_UPLOADS_DISABLED");
  const allowed = await planListingMedia(current, { tiktokVideoUrl: VIDEO_URL }, fetch, { tiktokOnly: true });
  assert.equal(allowed.ok, true);
  if (allowed.ok) {
    assert.equal(allowed.patch.videoUrl, "");
    assert.equal(allowed.patch.tiktokVideoId, VIDEO_ID);
  }
});

test("edge scope allows Scout/public routes and denies management pages and APIs", async () => {
  const { NextRequest } = await import("next/server");
  const { middleware } = await import("../src/middleware");
  const request = (pathname: string) => new NextRequest(`https://portal.ambuanestrealty.co.ke${pathname}`, {
    headers: { cookie: "ambua_scout_only=1" },
  });
  assert.equal(middleware(request("/settings/payments")).status, 403);
  assert.equal(middleware(request("/print/receipt/listing-1")).status, 403);
  assert.equal(middleware(request("/api/payments")).status, 403);
  assert.notEqual(middleware(request("/scout")).status, 403);
  assert.notEqual(middleware(request("/houses")).status, 403);
  assert.notEqual(middleware(request("/api/public/listings")).status, 403);
  assert.notEqual(middleware(request("/api/scout/profile")).status, 403);
});

test("edge CORS: public house-request APIs honour the marketplace allowlist, other APIs stay strict", async () => {
  const { NextRequest } = await import("next/server");
  const { middleware } = await import("../src/middleware");
  const call = (pathname: string, method: string, origin: string) =>
    middleware(
      new NextRequest(`https://portal.ambuanestrealty.co.ke${pathname}`, {
        method,
        headers: { origin },
      })
    );

  // "Post a House Request" from the apex domain: the route-level public CORS
  // always allowed this origin, but the edge rejected it with a bare 403
  // before the route ever ran, so the browser reported only a CORS failure.
  const apexPreflight = call("/api/public/house-requests", "OPTIONS", "https://ambuanestrealty.co.ke");
  assert.equal(apexPreflight.status, 204);
  assert.equal(apexPreflight.headers.get("access-control-allow-origin"), "https://ambuanestrealty.co.ke");
  assert.match(apexPreflight.headers.get("access-control-allow-methods") ?? "", /POST/);

  const wwwPreflight = call("/api/public/house-requests", "OPTIONS", "https://www.ambuanestrealty.co.ke");
  assert.equal(wwwPreflight.status, 204);
  assert.equal(wwwPreflight.headers.get("access-control-allow-origin"), "https://www.ambuanestrealty.co.ke");

  // Actual (non-preflight) public POSTs pass the edge and carry ACAO so the
  // browser can read the JSON response (including rate-limit errors).
  const apexPost = call("/api/public/house-requests", "POST", "https://ambuanestrealty.co.ke");
  assert.notEqual(apexPost.status, 403);
  assert.equal(apexPost.headers.get("access-control-allow-origin"), "https://ambuanestrealty.co.ke");

  // Unknown origins are still refused, without an ACAO header to read.
  const evilPreflight = call("/api/public/house-requests", "OPTIONS", "https://evil.example.com");
  assert.equal(evilPreflight.status, 403);
  assert.equal(evilPreflight.headers.get("access-control-allow-origin"), null);

  // The wider public list must never widen workspace/billing APIs.
  const billingPost = call("/api/payments/stk-push", "POST", "https://ambuanestrealty.co.ke");
  assert.equal(billingPost.status, 403);
  assert.equal(billingPost.headers.get("access-control-allow-origin"), null);
  const listingsPreflight = call("/api/marketplace/listings", "OPTIONS", "https://portal.ambuanestrealty.co.ke");
  assert.equal(listingsPreflight.status, 204);

  // Deployment-configured extra public origins work at the edge too.
  const previous = process.env.PUBLIC_API_EXTRA_ORIGINS;
  process.env.PUBLIC_API_EXTRA_ORIGINS = "https://houses.example.co.ke";
  try {
    const extraPreflight = call("/api/public/listings", "OPTIONS", "https://houses.example.co.ke");
    assert.equal(extraPreflight.status, 204);
    assert.equal(extraPreflight.headers.get("access-control-allow-origin"), "https://houses.example.co.ke");
  } finally {
    if (previous === undefined) delete process.env.PUBLIC_API_EXTRA_ORIGINS;
    else process.env.PUBLIC_API_EXTRA_ORIGINS = previous;
  }
});

test("route integration keeps audit, phone history and admin-only trust controls wired", () => {
  const create = readFileSync(path.join(ROOT, "src/app/api/marketplace/listings/route.ts"), "utf8");
  const edit = readFileSync(path.join(ROOT, "src/app/api/marketplace/listings/[id]/route.ts"), "utf8");
  const admin = readFileSync(path.join(ROOT, "src/app/api/marketplace/admin/agents/[id]/route.ts"), "utf8");
  const moderation = readFileSync(path.join(ROOT, "src/app/api/marketplace/admin/listings/[id]/route.ts"), "utf8");
  assert.match(create, /runListingAudit/);
  assert.match(edit, /recordListingPhoneChanges/);
  assert.match(edit, /export async function DELETE/);
  assert.match(admin, /requireMarketplaceAdmin/);
  assert.match(admin, /grant_trusted_bypass/);
  assert.match(moderation, /AUDIT_BLOCKED/);
});

test("temporary SKIP_SCOUT_LOGIN_OTP bypass stays gated on flag + trustedBypass", () => {
  const login = readFileSync(path.join(ROOT, "src/app/api/scout/login/route.ts"), "utf8");
  const reset = readFileSync(path.join(ROOT, "src/app/api/scout/reset-password/route.ts"), "utf8");
  const admin = readFileSync(path.join(ROOT, "src/app/api/marketplace/admin/agents/[id]/route.ts"), "utf8");
  const auth = readFileSync(path.join(ROOT, "src/lib/marketplace/scout-auth.ts"), "utf8");
  const queue = readFileSync(path.join(ROOT, "src/components/marketplace/AdminQueue.tsx"), "utf8");
  const pages = [
    readFileSync(path.join(ROOT, "src/app/scout/set-password/page.tsx"), "utf8"),
    readFileSync(path.join(ROOT, "src/app/scout/reset-password/page.tsx"), "utf8"),
  ].join("\n");

  // Login bypass: flag OR explicit trustedBypass grant, applied only after the
  // password check, and only to skip the unconfirmed-phone OTP block.
  assert.match(login, /scoutLoginOtpBypassEnabled\(\) \|\| agent\.trustedBypass === true/);
  assert.match(login, /!loginBypassActive/);
  assert.match(login, /TEMPORARY BYPASS/);

  // Reset/set-password: the admin link token path requires flag AND
  // trustedBypass and fails closed for everyone else; the 6-digit OTP path
  // remains available.
  assert.match(reset, /scoutLoginOtpBypassEnabled\(\) && agent\.trustedBypass === true/);
  assert.match(reset, /parsed\.data\.token && !trustedResetBypassActive/);
  assert.match(reset, /TEMPORARY BYPASS/);

  // Admin issuance stays behind the platform-owner session gate, returns a
  // copyable one-time link, and documents the temporary bypass.
  assert.match(admin, /requireMarketplaceAdmin/);
  assert.match(admin, /issueScoutAdminResetToken/);
  assert.match(admin, /scoutLoginOtpBypassEnabled\(\) && agent\.trustedBypass === true/);
  assert.match(admin, /TEMPORARY BYPASS/);

  // The primitives carry the removal plan comment and a long, high-entropy
  // token (not a 6-digit code) with a short TTL.
  assert.match(auth, /TEMPORARY SUPPORT BYPASS/);
  assert.match(auth, /randomBytes\(24\)\.toString\("base64url"\)/);
  assert.match(auth, /SCOUT_ADMIN_RESET_TTL_MS = 30 \* 60 \* 1000/);

  // The admin UI renders the copyable link box; scout pages accept ?token=.
  assert.match(queue, /Copy Reset Link/);
  assert.match(pages, /initialToken/);
});

test("phone normalization accepts +254, 254, 07xx and 7xx forms and rejects junk", () => {
  for (const raw of ["+254 712 345 678", "254712345678", "0712 345 678", "0712-345-678", "712345678", "+254-712-345-678"]) {
    assert.equal(normalizeKenyanPhone(raw), "254712345678", raw);
  }
  for (const raw of ["", "12345", "+1 415 555 0100", "0812345678x"]) {
    assert.equal(normalizeKenyanPhone(raw), "", raw);
  }
});

test("scout registration returns a field-specific error code for each invalid input", () => {
  const base = { fullName: "Jane", callPhone: "0712345678", tiktokHandle: "jane.eldoret", estates: ["Langas"], termsAccepted: true };
  const badPhone = parseScoutRegistration({ ...base, callPhone: "12345" }, NOW);
  assert.equal(badPhone.success, false);
  if (!badPhone.success) assert.equal(badPhone.code, "PHONE_INVALID");
  const badWa = parseScoutRegistration({ ...base, whatsappNumber: "999" }, NOW);
  assert.equal(badWa.success, false);
  if (!badWa.success) assert.equal(badWa.code, "WHATSAPP_INVALID");
  const badHandle = parseScoutRegistration({ ...base, tiktokHandle: "x" }, NOW);
  assert.equal(badHandle.success, false);
  if (!badHandle.success) assert.equal(badHandle.code, "TIKTOK_HANDLE_INVALID");
  const noTerms = parseScoutRegistration({ ...base, termsAccepted: false }, NOW);
  assert.equal(noTerms.success, false);
  if (!noTerms.success) assert.equal(noTerms.code, "SCOUT_TERMS_REQUIRED");
});

test("scout registration and agent/profile validation return 422 for invalid values, 400 for malformed JSON", () => {
  const register = readFileSync(path.join(ROOT, "src/app/api/scout/register/route.ts"), "utf8");
  assert.match(register, /INVALID_JSON[\s\S]*status: 400/);
  assert.match(register, /parsed\.error[\s\S]*status: 422/);
  assert.match(register, /SCOUT_ALREADY_REGISTERED[\s\S]*status: 409/);
  const agents = readFileSync(path.join(ROOT, "src/app/api/marketplace/agents/route.ts"), "utf8");
  assert.match(agents, /Enter a valid|valid Kenyan number[\s\S]*status: 422/);
  assert.match(agents, /already registered to another agent[\s\S]*status: 409/);
  const profile = readFileSync(path.join(ROOT, "src/app/api/scout/profile/route.ts"), "utf8");
  assert.match(profile, /PHONE_INVALID[\s\S]*status: 422/);
});

test("www static house-request bundle stays in sync with the patch and never sends raw requests blind", () => {
  const html = readFileSync(path.join(ROOT, "www-site/houses/index.html"), "utf8");
  const patch = readFileSync(path.join(ROOT, "www-site/ambuanestrealty-site.patch"), "utf8");
  // The patch's post-image for houses/index.html must equal the bundled file.
  const post = patch.split("diff --git a/houses/index.html")[1] ?? "";
  const added = post.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++")).map((line) => line.slice(1));
  for (const line of ["  <title>Ambua Nest Realty — Houses to rent, video walkthroughs from verified agents</title>", "function requestFallbackHtml(err, waHref, waLabel) {"]) {
    assert.ok(html.includes(line), `bundle missing: ${line}`);
    assert.ok(added.some((a) => a.includes(line.trim())), `patch missing: ${line.trim()}`);
  }
  assert.match(html, /API \+ '\/api\/public\/house-requests'/);
  assert.match(html, /isNetworkError/);
  assert.match(html, /data-retry/);
  assert.equal(/Eldoret House Finder/i.test(html), false);
});

test("trading-name guard: no legacy 'Eldoret House Finder' defaults outside migration/bootstrap cleanup", () => {
  const offenders: string[] = [];
  /**
   * `src/lib/assistant/branding.ts` is an allowed mention on purpose: the desk
   * recognises inbound "Eldoret House Finder" inquiries as Ambua Nest Realty
   * leads. It is a recognition alias for the platform workspace only and is
   * never used as any workspace's default trading name.
   */
  /**
   * Migrations/bootstrap seeds and founder social links legitimately carry the
   * house-hunting brand as a *profile label* (the Facebook page name), which is
   * not a workspace trading-name default. `CHANGES.md` records the rename.
   */
  const allowed = new Set([
    "src/db/bootstrap.ts",
    "drizzle/0000_baseline_schema.sql",
    "drizzle/0018_platform_billing_security.sql",
    "drizzle/meta/0000_snapshot.json",
    "sql/002_phase2_upgrades.sql",
    "docs/platform-billing.md",
    "src/lib/assistant/branding.ts",
    "CHANGES.md",
    "drizzle/0033_split_rails_founder_profile.sql",
    "src/db/split-rails-ddl.ts",
    "src/lib/founder-profile.ts",
    // A test that asserts the legacy trading name is ABSENT from default copy.
    "scripts/test-whatsapp-multitenant.ts",
  ]);
  const walk = (dir: string) => {
    for (const entry of readdirSync(dir)) {
      if (["node_modules", ".git", ".next"].includes(entry)) continue;
      const full = path.join(dir, entry);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.(tsx?|html|md|patch|json|sql)$/.test(entry)) {
        const rel = path.relative(ROOT, full);
        if (allowed.has(rel) || rel.endsWith("test-scout-portal.ts")) continue;
        if (/eldoret house finder/i.test(readFileSync(full, "utf8"))) offenders.push(rel);
      }
    }
  };
  walk(ROOT);
  assert.deepEqual(offenders, []);
});

// ---------------------------------------------------------------------------
// Real Eldoret house-hunter workflow: optional viewing fee + approximate
// locations (migration 0023, Scout Portal & Agent Workspace listing forms).
// ---------------------------------------------------------------------------

const LISTINGS_ROUTE = path.join(ROOT, "src/app/api/marketplace/listings/route.ts");
const LISTING_ROUTE = path.join(ROOT, "src/app/api/marketplace/listings/[id]/route.ts");
const SCOUT_LISTINGS_ROUTE = path.join(ROOT, "src/app/api/scout/listings/route.ts");
const SCOUT_LISTING_ROUTE = path.join(ROOT, "src/app/api/scout/listings/[id]/route.ts");
const MIGRATION_VIEWING_FEE = path.join(ROOT, "drizzle/0023_viewing_fee.sql");

test("viewing fee: blank/omitted stays NULL, a KES amount is kept, junk is rejected", () => {
  // Omitted (PATCH keeps the stored value).
  assert.deepEqual(parseViewingFeeKes(undefined), { ok: true, value: undefined });
  // Blank means "no fixed figure" on both create and edit.
  for (const blank of [null, "", "   ", "KES "]) {
    assert.deepEqual(parseViewingFeeKes(blank), { ok: true, value: null }, String(blank));
  }
  // Positive integers, including the way people type them.
  assert.deepEqual(parseViewingFeeKes(500), { ok: true, value: 500 });
  assert.deepEqual(parseViewingFeeKes("500"), { ok: true, value: 500 });
  assert.deepEqual(parseViewingFeeKes(" 1,500 "), { ok: true, value: 1500 });
  assert.deepEqual(parseViewingFeeKes("KES 500"), { ok: true, value: 500 });
  assert.deepEqual(parseViewingFeeKes(0), { ok: true, value: 0 });
  // Non-numeric and negative values are field-level errors (both routes → 422).
  for (const bad of ["abc", "5oo", 12.5, "12.5", true, {}, []]) {
    const parsed = parseViewingFeeKes(bad);
    assert.equal(parsed.ok, false, JSON.stringify(bad));
    if (!parsed.ok) assert.match(parsed.message, /Viewing fee/i);
  }
  const negative = parseViewingFeeKes(-100);
  assert.equal(negative.ok, false);
  if (!negative.ok) assert.match(negative.message, /cannot be negative/i);
  const huge = parseViewingFeeKes(MAX_VIEWING_FEE_KES + 1);
  assert.equal(huge.ok, false);

  // The listing payload itself is nullable and optional (create default NULL).
  const base = {
    title: "1 bedroom to let along Kisumu Road near Tamasha",
    unitType: "1br",
    eldoretArea: "Kisumu Road",
    monthlyRentKes: 12000,
    tiktokVideoUrl: VIDEO_URL,
  };
  const omitted = listingInputSchema.parse(base);
  assert.equal(omitted.viewingFeeKes, null);
  assert.equal(listingInputSchema.parse({ ...base, viewingFeeKes: 500 }).viewingFeeKes, 500);
  assert.equal(listingInputSchema.parse({ ...base, viewingFeeKes: null }).viewingFeeKes, null);
  // PATCH must not reapply the create default: omitted means "keep".
  assert.equal("viewingFeeKes" in listingPatchSchema.parse({}), false);
  assert.equal(listingPatchSchema.parse({ viewingFeeKes: null }).viewingFeeKes, null);
  assert.equal(listingPatchSchema.parse({ viewingFeeKes: 500 }).viewingFeeKes, 500);
});

test("viewing fee: Scout Portal and Agent Workspace endpoints answer 422 with a field-level message", () => {
  for (const route of [LISTINGS_ROUTE, LISTING_ROUTE]) {
    const source = readFileSync(route, "utf8");
    assert.match(source, /parseViewingFeeKes/, `${route} normalises the raw amount`);
    assert.match(source, /field: VIEWING_FEE_FIELD/, `${route} names the field`);
    assert.match(source, /VIEWING_FEE_INVALID[\s\S]*?status: 422/, `${route} answers 422`);
  }
  // /api/scout/listings + /api/scout/listings/[id] reuse the same handlers, so
  // scouts get exactly the same validation and payload.
  assert.match(readFileSync(SCOUT_LISTINGS_ROUTE, "utf8"), /marketplacePOST/);
  assert.match(readFileSync(SCOUT_LISTING_ROUTE, "utf8"), /marketplacePATCH/);
  // The edit route only writes the fee when the key was actually submitted.
  assert.match(readFileSync(LISTING_ROUTE, "utf8"), /if \(data\.viewingFeeKes !== undefined\) patch\.viewingFeeKes = data\.viewingFeeKes;/);
});

test("migration 0023 adds a nullable, replayable viewing_fee_kes and bootstrap mirrors it", () => {
  const sql = readFileSync(MIGRATION_VIEWING_FEE, "utf8");
  assert.match(sql, /ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "viewing_fee_kes" INTEGER NULL;/);
  assert.match(sql, /conname = 'chk_property_listings_viewing_fee'[\s\S]*conrelid = to_regclass\('public\.property_listings'\)/);
  assert.match(sql, /CHECK \("viewing_fee_kes" IS NULL OR "viewing_fee_kes" >= 0\)/);
  assert.equal((sql.match(/^CREATE\s+TABLE\s+"/gim) ?? []).length, 0, "no bare CREATE TABLE");
  assert.equal((sql.match(/\bADD\s+COLUMN\s+(?!IF\s+NOT\s+EXISTS)/gi) ?? []).length, 0, "every ADD COLUMN is IF NOT EXISTS");

  const bootstrap = readFileSync(path.join(ROOT, "src/db/bootstrap.ts"), "utf8");
  assert.match(bootstrap, /ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS viewing_fee_kes INTEGER NULL/);
  assert.match(bootstrap, /chk_property_listings_viewing_fee[\s\S]*conrelid = to_regclass\('public\.property_listings'\)/);
  assert.match(bootstrap, /await client\.query\(statement\)/, "bootstrap issues its statement through the savepoint wrapper");

  const schema = readFileSync(path.join(ROOT, "src/db/schema.ts"), "utf8");
  assert.match(schema, /viewingFeeKes: integer\("viewing_fee_kes"\)/);
});

test("public feed formatting: exact amount vs plain viewing-fee notice", () => {
  assert.equal(formatViewingFeeNotice(500), "Viewing fee charges apply: KES 500");
  assert.equal(formatViewingFeeNotice(1500), "Viewing fee charges apply: KES 1,500");
  assert.equal(formatViewingFeeNotice(null), "Viewing fee charges apply");
  assert.equal(formatViewingFeeNotice(undefined), "Viewing fee charges apply");
  assert.equal(formatViewingFeeNotice(0), "Viewing fee charges apply");
  assert.equal(formatViewingFeeNotice(Number.NaN), "Viewing fee charges apply");
});

test("public listing DTO carries viewingFeeKes and the approximate landmark, never private agent data", async () => {
  process.env.DATABASE_URL ||= "postgresql://test:test@127.0.0.1:5432/test";
  const { toPublicListing } = await import("../src/lib/marketplace/server");
  const listingRow = {
    id: "lst_1",
    listingCode: "ANR-ELD-001",
    agentId: "scout-1",
    title: "1 bedroom to let along Kisumu Road near Tamasha",
    description: "Tiled, water 24/7",
    unitType: "1br",
    eldoretArea: "Kisumu Road",
    county: "Uasin Gishu",
    city: "Eldoret",
    monthlyRentKes: 12000,
    depositKes: 12000,
    viewingFeeKes: 500,
    callPhone: "",
    whatsappPhone: "",
    auditStatus: "clean",
    riskScore: 0,
    auditFlags: [],
    oembedMetadata: {},
    auditedAt: null,
    videoUrl: "",
    tiktokVideoUrl: null,
    tiktokVideoId: null,
    thumbnailUrl: "",
    photoUrls: [],
    amenities: [],
    availabilityStatus: "available",
    moderationStatus: "live",
    moderationNote: "",
    lastConfirmedAt: NOW,
    viewsCount: 3,
    createdAt: NOW,
    updatedAt: NOW,
  };
  const agentRow = {
    id: "scout-1",
    fullName: "Scout Jane",
    agencyName: "Ambua Nest Realty",
    phone: "254712345678",
    whatsappPhone: "254712345678",
    verificationStatus: "verified",
    tiktokHandle: "ambuanestrealty",
  };
  const dto = toPublicListing({
    listing: listingRow as unknown as Parameters<typeof toPublicListing>[0]["listing"],
    agent: agentRow as unknown as Parameters<typeof toPublicListing>[0]["agent"],
  });
  assert.equal(dto.viewingFeeKes, 500);
  assert.equal(dto.landmark, "near Tamasha");
  assert.equal(formatViewingFeeNotice(dto.viewingFeeKes), "Viewing fee charges apply: KES 500");
  // A blank/null fee in the database survives as NULL (plain notice publicly).
  const cleared = toPublicListing({
    listing: { ...listingRow, viewingFeeKes: null } as unknown as Parameters<typeof toPublicListing>[0]["listing"],
    agent: agentRow as unknown as Parameters<typeof toPublicListing>[0]["agent"],
  });
  assert.equal(cleared.viewingFeeKes, null);
  assert.equal(formatViewingFeeNotice(cleared.viewingFeeKes), "Viewing fee charges apply");
  // Public DTO keys only — no access-code hash, trust decision or ID/BRS ref.
  assert.equal("scoutAccessCodeHash" in dto.agent, false);
  assert.equal("trustedBypass" in dto.agent, false);
  assert.equal("idOrBrsRef" in dto.agent, false);
  // Public agent fields: rating aggregates (from published reviews only) were added deliberately.
  assert.deepEqual(Object.keys(dto.agent).sort(), [
    "agencyName",
    "id",
    "name",
    "phone",
    "ratingAvg",
    "reviewCount",
    "tiktokHandle",
    "tiktokProfileUrl",
    "verified",
    "whatsappPhone",
  ]);
  // managed_by defaults to AGENT when a listing predates the column; LANDLORD passes through.
  assert.equal(dto.managedBy, "AGENT");
  const landlord = toPublicListing({
    listing: { ...listingRow, managedBy: "LANDLORD" } as unknown as Parameters<typeof toPublicListing>[0]["listing"],
    agent: agentRow as unknown as Parameters<typeof toPublicListing>[0]["agent"],
  });
  assert.equal(landlord.managedBy, "LANDLORD");
  // The public feed route returns that DTO directly (no widening of the payload).
  const route = readFileSync(path.join(ROOT, "src/app/api/public/listings/route.ts"), "utf8");
  assert.match(route, /listPublicListings/);
  const server = readFileSync(path.join(ROOT, "src/lib/marketplace/server.ts"), "utf8");
  assert.match(server, /viewingFeeKes: typeof listing\.viewingFeeKes === "number"/);
});

test("approximate landmark display: '1-Bedroom · Kisumu Road (near Tamasha)'", () => {
  assert.equal(extractApproximateLandmark("1 bedroom to let along Kisumu Road near Tamasha"), "near Tamasha");
  assert.equal(extractApproximateLandmark("Bedsitter near Ndupawa"), "near Ndupawa");
  assert.equal(extractApproximateLandmark("2 bedroom, opposite Unit Homes"), "near Unit Homes");
  assert.equal(extractApproximateLandmark("Shop near Tamasha or Ndupawa"), "near Tamasha");
  assert.equal(extractApproximateLandmark("3 bedroom apartment in Langas"), "");
  assert.equal(extractApproximateLandmark("", null, undefined), "");
  // Falls back to a landmark named without a lead word.
  assert.equal(extractApproximateLandmark("Kona Junction bedsitter, tiled"), "near Kona Junction");
  assert.equal(formatListingLocation("1-Bedroom", "Kisumu Road", "near Tamasha"), "1-Bedroom · Kisumu Road (near Tamasha)");
  assert.equal(formatListingLocation("1-Bedroom", "Kisumu Road", ""), "1-Bedroom · Kisumu Road");
  assert.equal(formatListingLocation("Bedsitter", "near Ndupawa", "near Ndupawa"), "Bedsitter · near Ndupawa");
  assert.equal(
    formatListingLocation("1-Bedroom", "Kisumu Road", extractApproximateLandmark("1 bedroom to let along Kisumu Road near Tamasha")),
    "1-Bedroom · Kisumu Road (near Tamasha)"
  );
});

test("audit gate accepts Uasin Gishu corridor/estate + approximate landmark captions as complete", () => {
  const corridor = evaluateListingAudit(input({
    agent: agent({ operatingEstates: ["Kisumu Road"] }),
    listing: listing({
      title: "1 bedroom to let along Kisumu Road near Tamasha",
      description: "Tiled, water 24/7, own meter",
      eldoretArea: "Kisumu Road",
    }),
  }));
  assert.equal(corridor.auditStatus, "clean", JSON.stringify(codes(corridor)));

  for (const area of ["near Ndupawa", "near Unit Homes", "near Kona Junction"]) {
    const landmark = evaluateListingAudit(input({
      listing: listing({ title: `Bedsitter to let, ${area}`, description: "Tiled, water 24/7", eldoretArea: area }),
    }));
    assert.equal(landmark.auditStatus, "clean", `${area}: ${JSON.stringify(codes(landmark))}`);
  }
  // Trusted bypass is not needed for these, and no exact plot/building is ever required.
  assert.equal(isCompleteApproximateLocation("1 bedroom to let along Kisumu Road near Tamasha"), true);
  assert.equal(isCompleteApproximateLocation("near Ndupawa"), true);
  assert.equal(isCompleteApproximateLocation("Eldoret"), false);
});

test("audit gate still flags vague city-only and out-of-county locations", () => {
  const vague = evaluateListingAudit(input({
    listing: listing({ title: "House to let", description: "Call me", eldoretArea: "Eldoret", city: "Eldoret" }),
  }));
  assert.equal(vague.auditStatus, "flagged_review");
  assert.ok(codes(vague).includes("vague_location"));
  assert.equal(isCompleteApproximateLocation("Eldoret", "House to let"), false);

  const outside = evaluateListingAudit(input({ listing: listing({ county: "Nakuru" }) }));
  assert.ok(codes(outside).includes("out_of_county"));

  // A different canonical estate (not a landmark) is still an estate mismatch.
  const wrongEstate = evaluateListingAudit(input({
    listing: listing({ title: "1 bedroom to let in Kapsoya", eldoretArea: "Kapsoya" }),
  }));
  assert.ok(codes(wrongEstate).includes("outside_operating_estates"));

  // The new review flag is bypassable by a verified trusted scout, like the rest.
  const trusted = evaluateListingAudit(input({
    agent: agent({ trustedBypass: true }),
    listing: listing({ title: "House to let", description: "Call me", eldoretArea: "Eldoret", city: "Eldoret" }),
  }));
  assert.equal(trusted.auditStatus, "clean");
  assert.ok(trusted.bypassedFlags.some((flag) => flag.code === "vague_location"));
});

test("viewing_fee_kes never distorts the monthly rent anomaly checks", () => {
  const withFee = evaluateListingAudit(input({ listing: listing({ monthlyRentKes: 12000, viewingFeeKes: 50000 }) }));
  assert.equal(withFee.auditStatus, "clean", JSON.stringify(codes(withFee)));
  assert.equal(codes(withFee).some((code) => code.startsWith("price_")), false);

  const bait = evaluateListingAudit(input({ listing: listing({ monthlyRentKes: 999999, viewingFeeKes: 500 }) }));
  assert.ok(codes(bait).includes("price_outlier"), "rent is still audited on its own");

  const missingRent = evaluateListingAudit(input({
    listing: listing({ monthlyRentKes: undefined, viewingFeeKes: 500 }),
  }));
  assert.ok(codes(missingRent).includes("price_missing"), "a viewing fee is not a rent");
});

test("listing forms use the standard Eldoret house-hunter copy and the optional viewing fee field", () => {
  // The copy itself is shared, so the portals can never drift apart.
  assert.equal(LISTING_TITLE_PLACEHOLDER, "e.g., 1 bedroom to let along Kisumu Road near Tamasha");
  assert.equal(LISTING_LANDMARK_PLACEHOLDER, "e.g., near Tamasha or Ndupawa (do not enter exact plot/apartment name)");
  assert.equal(
    LISTING_LANDMARK_HELPER,
    "Protect your viewing fee—always share the road/estate and a nearby landmark (like near Tamasha or Ndupawa), never the exact plot or apartment name."
  );
  assert.equal(VIEWING_FEE_LABEL, "Viewing Fee (KES — Optional)");
  assert.equal(
    VIEWING_FEE_PLACEHOLDER,
    "e.g., 500 (leave blank to show 'Viewing fee charges apply' without a fixed figure)"
  );
  assert.equal(
    VIEWING_FEE_HELPER,
    "Public listings always state that viewing fee charges apply. Enter an exact KES amount if you want it shown upfront, or leave blank."
  );

  for (const file of ["src/components/scout/ScoutPortal.tsx", "src/components/marketplace/AgentWorkspace.tsx"]) {
    const source = readFileSync(path.join(ROOT, file), "utf8");
    for (const copy of [
      "LISTING_TITLE_PLACEHOLDER",
      "LISTING_LANDMARK_PLACEHOLDER",
      "LISTING_LANDMARK_HELPER",
      "LISTING_LANDMARK_LABEL",
      "VIEWING_FEE_LABEL",
      "VIEWING_FEE_PLACEHOLDER",
      "VIEWING_FEE_HELPER",
    ]) {
      assert.ok(source.includes(copy), `${file} must render ${copy}`);
    }
    assert.match(source, /viewingFeeKes/, `${file} submits the fee`);
    assert.match(source, /parseViewingFeeKes/, `${file} validates the fee before submitting`);
    assert.match(source, /formatViewingFeeNotice/, `${file} shows the public notice on its own cards`);
    assert.match(source, /formatListingLocation/, `${file} shows the approximate location`);
  }
  // Scout Portal shares one form for create and edit; the agent workspace edits
  // the fee in place on its listing cards.
  assert.match(readFileSync(path.join(ROOT, "src/components/scout/ScoutPortal.tsx"), "utf8"), /initial\?\.viewingFeeKes/);
  assert.match(readFileSync(path.join(ROOT, "src/components/marketplace/AgentWorkspace.tsx"), "utf8"), /VIEWING_FEE_FIELD\]: fee\.value/);
});

test("public feed (portal + static bundle) shows the location and the fee notice next to the WhatsApp action", () => {
  const feed = readFileSync(path.join(ROOT, "src/components/marketplace/HouseFeed.tsx"), "utf8");
  assert.match(feed, /formatViewingFeeNotice\(listing\.viewingFeeKes\)/);
  assert.match(feed, /formatListingLocation/);
  assert.match(feed, /data-viewing-fee=\{listing\.viewingFeeKes \?\? ""\}/);

  const html = readFileSync(path.join(ROOT, "www-site/houses/index.html"), "utf8");
  assert.match(html, /function feeNotice\(l\)/);
  assert.match(html, /'Viewing fee charges apply: ' \+ kes\(n\) : 'Viewing fee charges apply'/);
  assert.match(html, /function locationLabel\(l\)/);
  assert.match(html, /'<p class="fee" data-fee="/);
  assert.match(html, /data-fee=/);
});

test("www bundle and ambuanestrealty-site.patch are byte-identical (base 9933364)", () => {
  const html = readFileSync(path.join(ROOT, "www-site/houses/index.html"), "utf8");
  const patch = readFileSync(path.join(ROOT, "www-site/ambuanestrealty-site.patch"), "utf8");
  const section = patch.split("diff --git a/houses/index.html b/houses/index.html")[1] ?? "";
  assert.ok(section, "patch carries houses/index.html");

  // The patch's post-image blob hash must be the bundle's real git blob hash,
  // so the two files can never drift apart.
  const blob = (content: string) =>
    crypto.createHash("sha1").update(`blob ${Buffer.byteLength(content)}\0${content}`).digest("hex");
  const index = /index ([0-9a-f]{7,40})\.\.([0-9a-f]{7,40})/.exec(section);
  assert.ok(index, "patch has an index line");
  assert.equal(index![1].slice(0, 7), "9933364", "generated against base 9933364");
  assert.equal(index![2].slice(0, 7), blob(html).slice(0, 7), "post-image is the bundled file");

  // Replay every hunk against the bundle: context + added lines must match the
  // file at the exact line numbers the patch claims.
  const bundleLines = html.split("\n");
  const patchLines = section.split("\n");
  const mismatches: string[] = [];
  let hunks = 0;
  let i = 0;
  while (i < patchLines.length) {
    const header = /^@@ -\d+(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(patchLines[i] ?? "");
    if (!header) {
      i += 1;
      continue;
    }
    hunks += 1;
    let cursor = Number(header[1]) - 1;
    i += 1;
    while (i < patchLines.length && !(patchLines[i] ?? "").startsWith("@@") && !(patchLines[i] ?? "").startsWith("diff --git")) {
      const line = patchLines[i] ?? "";
      const tag = line.slice(0, 1);
      if (tag === " " || tag === "+") {
        if (bundleLines[cursor] !== line.slice(1)) {
          mismatches.push(`line ${cursor + 1}: ${JSON.stringify(line.slice(1))} ≠ ${JSON.stringify(bundleLines[cursor])}`);
        }
        cursor += 1;
      }
      i += 1;
    }
  }
  assert.ok(hunks > 0, "patch has hunks");
  assert.deepEqual(mismatches.slice(0, 5), []);

  // The viewing-fee work is what this patch adds, on top of the existing bundle.
  const added = section.split("\n").filter((line) => line.startsWith("+") && !line.startsWith("+++"));
  assert.ok(added.some((line) => line.includes("Viewing fee charges apply")), "patch adds the fee notice");
  assert.ok(added.some((line) => line.includes("function feeNotice(l)")), "patch adds the fee formatter");
  assert.ok(added.some((line) => line.includes("function locationLabel(l)")), "patch adds the approximate location");
});

// ---------------------------------------------------------------------------
// Smart TikTok caption auto-parser + "Share from TikTok" (Web Share Target).
// The manual link-paste forms and the optional viewing_fee_kes workflow stay
// exactly as they were; everything below only *pre-fills* them.
// ---------------------------------------------------------------------------

test("caption parser: Eldoret examples from real scout captions", () => {
  const unitHomes = parseTikTokCaption("one bedroom to let along kisumu road blueberry near unit homes 15k plus 15k deposit");
  assert.equal(unitHomes.unitType, "1br");
  assert.equal(unitHomes.monthlyRentKes, 15000, "the first 15k is the rent");
  assert.equal(unitHomes.depositKes, 15000, "the labelled deposit is not the rent");
  assert.equal(unitHomes.viewingFeeKes, null, "no viewing fee mentioned stays null");
  assert.equal(unitHomes.estate, "Kisumu Road");
  assert.equal(unitHomes.eldoretArea, "Kisumu Road");
  assert.equal(unitHomes.landmark, "near Unit Homes");
  assert.deepEqual(unitHomes.missingFields, []);

  const tamasha = parseTikTokCaption("1 bedroom to let along kisumu road near tamasha 15k viewing fee 500");
  assert.equal(tamasha.unitType, "1br");
  assert.equal(tamasha.monthlyRentKes, 15000, "'15k' before 'viewing fee 500' is the rent, not the fee");
  assert.equal(tamasha.viewingFeeKes, 500);
  assert.equal(tamasha.depositKes, null);
  assert.equal(tamasha.estate, "Kisumu Road");
  assert.equal(tamasha.landmark, "near Tamasha");
  assert.equal(formatViewingFeeNotice(tamasha.viewingFeeKes), "Viewing fee charges apply: KES 500");

  const kapsoya = parseTikTokCaption("bedsitter kapsoya near kona junction 6500");
  assert.equal(kapsoya.unitType, "bedsitter");
  assert.equal(kapsoya.monthlyRentKes, 6500);
  assert.equal(kapsoya.estate, "Kapsoya");
  assert.equal(kapsoya.eldoretArea, "Kapsoya");
  assert.equal(kapsoya.landmark, "near Kona Junction");
  assert.equal(kapsoya.viewingFeeKes, null);
  assert.equal(formatViewingFeeNotice(kapsoya.viewingFeeKes), "Viewing fee charges apply");
});

test("caption parser: rent formats, deposit labels and phone numbers", () => {
  assert.equal(parseTikTokCaption("bedsitter langas KES 15000").monthlyRentKes, 15000);
  assert.equal(parseTikTokCaption("bedsitter langas 15,000").monthlyRentKes, 15000);
  assert.equal(parseTikTokCaption("bedsitter langas 15000/=").monthlyRentKes, 15000);
  assert.equal(parseTikTokCaption("bedsitter langas 15k/month").monthlyRentKes, 15000);
  assert.equal(parseTikTokCaption("bedsitter langas rent is 15k").monthlyRentKes, 15000);
  assert.equal(parseTikTokCaption("bedsitter langas KSh 15k").monthlyRentKes, 15000);

  // A deposit-only caption has no rent to guess at.
  const depositOnly = parseTikTokCaption("bedsitter langas 15k deposit");
  assert.equal(depositOnly.monthlyRentKes, null);
  assert.equal(depositOnly.depositKes, 15000);
  assert.ok(depositOnly.missingFields.includes(CAPTION_MISSING_RENT_LABEL));

  // Label-first phrasing: the "rent"-labelled amount wins.
  const labelled = parseTikTokCaption("deposit 15k, rent 20000, kapsoya");
  assert.equal(labelled.monthlyRentKes, 20000);
  assert.equal(labelled.depositKes, 15000);

  // A phone number in the caption is never rent.
  const withPhone = parseTikTokCaption("2bd pioneer near ndupawa 25k viewing 300 call 0712345678");
  assert.equal(withPhone.monthlyRentKes, 25000);
  assert.equal(withPhone.viewingFeeKes, 300, "'viewing 300' without the word 'fee' still counts");
  assert.equal(withPhone.title.includes("0712345678"), false, "phones are stripped from the suggested title");
});

test("caption parser: viewing fee only when the caption mentions one", () => {
  assert.equal(parseTikTokCaption("bedsitter kapsoya 6500").viewingFeeKes, null);
  assert.equal(parseTikTokCaption("bedsitter kapsoya 6500 viewing fee 500").viewingFeeKes, 500);
  assert.equal(parseTikTokCaption("bedsitter kapsoya 6500 viewing 300").viewingFeeKes, 300);
  assert.equal(parseTikTokCaption("bedsitter kapsoya 6500, 500 viewing fee").viewingFeeKes, 500);
  assert.equal(parseTikTokCaption("bedsitter kapsoya 6500 viewing fee KES 1,000").viewingFeeKes, 1000);
  // A huge "viewing fee" is not auto-filled as a gotcha figure.
  assert.equal(parseTikTokCaption("bedsitter kapsoya 6500 viewing fee 99999999").viewingFeeKes, null);
});

test("caption parser: unit types (and single rooms are never mapped)", () => {
  assert.equal(parseTikTokCaption("studio to let in langas 8k").unitType, "bedsitter");
  assert.equal(parseTikTokCaption("bedsitter to let").unitType, "bedsitter");
  assert.equal(parseTikTokCaption("1bd to let").unitType, "1br");
  assert.equal(parseTikTokCaption("one bedroom to let").unitType, "1br");
  assert.equal(parseTikTokCaption("1-bedroom to let").unitType, "1br");
  assert.equal(parseTikTokCaption("2bd to let").unitType, "2br");
  assert.equal(parseTikTokCaption("two bedroom to let").unitType, "2br");
  assert.equal(parseTikTokCaption("2-bedroom to let").unitType, "2br");
  assert.equal(parseTikTokCaption("3 bedroom to let").unitType, "3br_plus");
  assert.equal(parseTikTokCaption("3br to let").unitType, "3br_plus");
  assert.equal(parseTikTokCaption("commercial shop to let in pioneer").unitType, "commercial_shop");
  assert.equal(parseTikTokCaption("shop to let in racecourse").unitType, "commercial_shop");
  assert.equal(parseTikTokCaption("stall to let in huruma").unitType, "commercial_shop");
  assert.equal(parseTikTokCaption("single room to let in langas").unitType, null);
  assert.equal(parseTikTokCaption("house to let, call me").unitType, null);
});

test("caption parser: Eldoret estates, corridors and landmarks — nothing invented", () => {
  for (const [caption, estate, area] of [
    ["bedsitter pioneer 6k", "Pioneer", "Pioneer"],
    ["bedsitter langas 6k", "Langas", "Langas"],
    ["bedsitter kapsoya 6k", "Kapsoya", "Kapsoya"],
    ["bedsitter racecourse 6k", "Racecourse", "Racecourse"],
    ["bedsitter annex 6k", "Annex", "Annex"],
    ["bedsitter west indies 6k", "West Indies", "West Indies"],
    ["bedsitter elgon view 6k", "Elgon View", "Elgon View"],
    ["bedsitter kimumu 6k", "Kimumu", "Kimumu"],
    ["bedsitter action 6k", "Action", "Action"],
    ["bedsitter along kisumu road 6k", "Kisumu Road", "Kisumu Road"],
    ["bedsitter chepkoilel 6k", "Chepkoilel", "Chepkoilel"],
    ["bedsitter maili nne 6k", "Maili Nne", "Maili Nne"],
    ["bedsitter huruma 6k", "Huruma", "Huruma"],
    ["bedsitter sosiani 6k", "Sosiani", ""],
    ["bedsitter along uganda road 6k", "Uganda Road", ""],
  ] as const) {
    const parsed = parseTikTokCaption(caption);
    assert.equal(parsed.estate, estate, caption);
    assert.equal(parsed.eldoretArea, area, `${caption} canonical area`);
  }
  // "Action" must not match inside other words.
  assert.equal(findCaptionEstate("no transaction fees, bedsitter"), "");
  assert.equal(findCaptionEstate("kisumuroad bedsitter"), "Kisumu Road");
  assert.equal(findCaptionEstate(""), "");

  // Approximate landmarks are kept; exact building/plot names are not invented.
  assert.equal(parseTikTokCaption("1 bedroom kisumu road near tamasha 15k").landmark, "near Tamasha");
  assert.equal(parseTikTokCaption("bedsitter near ndupawa 6k").landmark, "near Ndupawa");
  assert.equal(parseTikTokCaption("bedsitter opposite unit homes 6k").landmark, "near Unit Homes");
  assert.equal(parseTikTokCaption("bedsitter kapsoya blueberry apartments 6k").landmark, "");
  assert.equal(parseTikTokCaption("bedsitter kapsoya blueberry apartments 6k").estate, "Kapsoya");

  const vague = parseTikTokCaption("house to let in eldoret");
  assert.equal(vague.estate, "");
  assert.equal(vague.landmark, "");
  assert.ok(vague.missingFields.includes("Estate / approximate landmark"));
});

test("caption parser: suggested title cleaning and merged parses", () => {
  const messy = parseTikTokCaption("Check out Jane's video! 1 bedroom kapsoya near kona junction 12k #eldoret #fyp https://vm.tiktok.com/ZMabc123/");
  assert.equal(messy.title, "1 bedroom kapsoya near kona junction 12k");
  assert.equal(messy.monthlyRentKes, 12000, "the shared URL's digits are never rent");
  assert.equal(cleanTikTokCaptionText("  bedsitter   kapsoya  "), "bedsitter kapsoya");

  const empty = parseTikTokCaption("", null, undefined, "#fyp");
  assert.equal(empty.title, "");
  assert.equal(empty.monthlyRentKes, null);
  assert.deepEqual(empty.missingFields, ["Title / caption", "Monthly rent (KES)", "Estate / approximate landmark"]);

  // oEmbed parse wins, shared text only fills gaps.
  const merged = mergeParsedCaptions(
    parseTikTokCaption("1 bedroom kisumu road near tamasha 15k"),
    parseTikTokCaption("1 bedroom kisumu road near tamasha viewing fee 500")
  );
  assert.equal(merged.monthlyRentKes, 15000);
  assert.equal(merged.viewingFeeKes, 500);
  assert.equal(merged.landmark, "near Tamasha");
});

test("share params: TikTok link extraction and ?shared=1 pre-fill inputs", () => {
  assert.equal(extractTikTokUrlFromText("Watch this https://vm.tiktok.com/ZMabc123/ please"), "https://vm.tiktok.com/ZMabc123/");
  assert.equal(extractTikTokUrlFromText("see https://www.tiktok.com/@ambuanestrealty/video/7312345678901234567!"), "https://www.tiktok.com/@ambuanestrealty/video/7312345678901234567");
  assert.equal(extractTikTokUrlFromText("vm.tiktok.com/ZMabc123/"), "https://vm.tiktok.com/ZMabc123/");
  assert.equal(extractTikTokUrlFromText("no link here 12k"), "");
  assert.equal(extractTikTokUrlFromText(null), "");
  assert.equal(extractTikTokUrlFromText(42), "");

  const fromParams = parseTikTokShareParams(new URLSearchParams("shared=1&url=https%3A%2F%2Fvm.tiktok.com%2FZMabc123%2F&text=1%20bedroom%20kapsoya%2012k"));
  assert.equal(fromParams.isShared, true);
  assert.equal(fromParams.tiktokUrl, "https://vm.tiktok.com/ZMabc123/");
  assert.equal(fromParams.sharedText, "1 bedroom kapsoya 12k");

  // TikTok often puts the link inside the text param instead of `url`.
  const fromText = parseTikTokShareParams(new URLSearchParams("text=Check%20this%20https%3A%2F%2Fvt.tiktok.com%2Fxyz%2F%20now"));
  assert.equal(fromText.tiktokUrl, "https://vt.tiktok.com/xyz/");
  const fromTitle = parseTikTokShareParams({ title: "bedsitter kapsoya 6500 https://vm.tiktok.com/ZM9/" });
  assert.equal(fromTitle.tiktokUrl, "https://vm.tiktok.com/ZM9/");
  assert.equal(fromTitle.sharedText, "bedsitter kapsoya 6500 https://vm.tiktok.com/ZM9/");

  const plain = parseTikTokShareParams(new URLSearchParams(""));
  assert.deepEqual(plain, { isShared: false, tiktokUrl: "", sharedText: "", sharedTitle: "" });
  const unrelated = parseTikTokShareParams("?code=ANR-ELD-001");
  assert.equal(unrelated.isShared, false);
});

test("auto-fill patch: fills only untouched, still-empty fields and reports gaps", () => {
  const parsed = parseTikTokCaption("1 bedroom to let along kisumu road near tamasha 15k viewing fee 500");
  const fresh = buildCaptionAutoFillPatch(parsed, {});
  assert.equal(fresh.title, parsed.title);
  assert.equal(fresh.unitType, "1br");
  assert.equal(fresh.eldoretArea, "Kisumu Road");
  assert.equal(fresh.monthlyRentKes, 15000);
  assert.equal(fresh.viewingFeeKes, 500);
  assert.equal(fresh.depositKes, undefined);
  assert.equal(fresh.description, undefined, "caption already carries the landmark in the title");
  assert.equal(fresh.estate, "Kisumu Road");
  assert.equal(fresh.landmark, "near Tamasha");
  assert.deepEqual(fresh.missingFields, []);

  // Fields the user already edited (or filled) are never overwritten.
  const edited = buildCaptionAutoFillPatch(
    parsed,
    { title: "My own caption", monthlyRentKes: "9000", viewingFeeKes: "250" },
    ["title", "monthlyRentKes", "unitType", "eldoretArea"]
  );
  assert.equal(edited.title, undefined);
  assert.equal(edited.monthlyRentKes, undefined);
  assert.equal(edited.viewingFeeKes, undefined, "a typed viewing fee is kept");
  assert.equal(edited.unitType, undefined);
  assert.equal(edited.eldoretArea, undefined);
  assert.deepEqual(edited.missingFields, [], "user-supplied values are not 'missing'");

  // Untouched-but-filled fields are kept too (manual flow first).
  const typedRent = buildCaptionAutoFillPatch(parsed, { monthlyRentKes: 11000 });
  assert.equal(typedRent.monthlyRentKes, undefined);
  assert.equal(typedRent.title, parsed.title);

  // Rent omitted from the caption stays missing, in plain English.
  const noRent = buildCaptionAutoFillPatch(parseTikTokCaption("bedsitter kapsoya near kona junction"), {});
  assert.equal(noRent.monthlyRentKes, undefined);
  assert.deepEqual(noRent.missingFields, [CAPTION_MISSING_RENT_LABEL]);
  assert.equal(noRent.landmark, "near Kona Junction");

  // A caption longer than the title still lands its landmark in Description.
  const longCaption = `${"x".repeat(150)} near Tamasha`;
  const longParsed = parseTikTokCaption(`bedsitter kapsoya ${longCaption} 6k`);
  const longPatch = buildCaptionAutoFillPatch(longParsed, {});
  assert.ok((longPatch.title ?? "").length <= 140);
  assert.match(longPatch.description ?? "", /near Tamasha/);
});

test("caption preview: resolves share links via oEmbed and never saves", async () => {
  const fakeFetch: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://vm.tiktok.com/")) {
      return new Response(null, { status: 302, headers: { location: VIDEO_URL } });
    }
    if (url.startsWith("https://www.tiktok.com/oembed")) {
      return new Response(
        JSON.stringify({
          author_unique_id: "ambuanestrealty",
          author_nickname: "Ambua Nest",
          title: "1 bedroom to let along Kisumu Road near Tamasha 15k viewing fee 500",
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const preview = await resolveTikTokCaptionPreview(
    { tiktokUrl: "https://vm.tiktok.com/ZMabc123/", text: "bedsitter kapsoya" },
    fakeFetch
  );
  assert.equal(preview.videoId, VIDEO_ID);
  assert.equal(preview.videoUrl, VIDEO_URL);
  assert.equal(preview.handle, "ambuanestrealty");
  assert.equal(preview.authorName, "Ambua Nest");
  assert.equal(preview.parsed.unitType, "1br");
  assert.equal(preview.parsed.monthlyRentKes, 15000);
  assert.equal(preview.parsed.viewingFeeKes, 500);
  assert.equal(preview.parsed.estate, "Kisumu Road");
  assert.equal(preview.parsed.landmark, "near Tamasha");
  assert.equal(preview.oembedWarning, undefined);
});

test("caption preview: shared-text fallback and typed failures", async () => {
  const deadOembed: typeof fetch = async (input) => {
    const url = String(input);
    if (url.startsWith("https://www.tiktok.com/oembed")) {
      return new Response("nope", { status: 404 });
    }
    throw new Error(`unexpected fetch: ${url}`);
  };
  const fallback = await resolveTikTokCaptionPreview(
    { tiktokUrl: VIDEO_URL, text: "bedsitter kapsoya near kona junction 6500 viewing 300" },
    deadOembed
  );
  assert.match(fallback.oembedWarning ?? "", /shared/i);
  assert.equal(fallback.parsed.unitType, "bedsitter");
  assert.equal(fallback.parsed.monthlyRentKes, 6500);
  assert.equal(fallback.parsed.viewingFeeKes, 300);
  assert.equal(fallback.handle, "ambuanestrealty", "canonical handle survives an oEmbed outage");

  await assert.rejects(
    () => resolveTikTokCaptionPreview({}, deadOembed),
    (error: unknown) => error instanceof TikTokCaptionPreviewError && error.code === "TIKTOK_URL_REQUIRED" && error.status === 400
  );
  await assert.rejects(
    () => resolveTikTokCaptionPreview({ tiktokUrl: "https://www.tiktok.com/@ambuanestrealty" }, deadOembed),
    (error: unknown) => error instanceof TikTokCaptionPreviewError && error.code === "TIKTOK_LINK_INVALID"
  );
  await assert.rejects(
    () => resolveTikTokCaptionPreview({ tiktokUrl: VIDEO_URL }, deadOembed),
    (error: unknown) => error instanceof TikTokCaptionPreviewError && error.code === "TIKTOK_OEMBED_FAILED" && error.status === 502
  );
});

test("auto-filled listings still pass through the full Anti-Scam Audit Gate", () => {
  // A caption-parsed listing is audited exactly like a manually typed one:
  // handle check, rent bands, landmark location and the viewing fee rule.
  const parsed = parseTikTokCaption("1 bedroom to let along kisumu road near tamasha 15k viewing fee 500");
  const cleanAgent = agent({ operatingEstates: ["Kisumu Road"] });
  const result = evaluateListingAudit(input({
    agent: cleanAgent,
    listing: listing({
      title: parsed.title,
      unitType: parsed.unitType ?? "1br",
      eldoretArea: parsed.eldoretArea || "Kisumu Road",
      monthlyRentKes: parsed.monthlyRentKes ?? 0,
      viewingFeeKes: parsed.viewingFeeKes,
    }),
    oembed: { author_unique_id: "ambuanestrealty", title: parsed.caption },
  }));
  assert.equal(result.auditStatus, "clean", JSON.stringify(codes(result)));

  // Rent omitted from the caption is caught by the gate, not waved through.
  const noRentParsed = parseTikTokCaption("bedsitter kapsoya near kona junction");
  const missingRent = evaluateListingAudit(input({
    agent: agent(),
    listing: listing({
      title: noRentParsed.title,
      unitType: noRentParsed.unitType ?? "bedsitter",
      eldoretArea: noRentParsed.eldoretArea || "Kapsoya",
      monthlyRentKes: noRentParsed.monthlyRentKes ?? undefined,
      viewingFeeKes: noRentParsed.viewingFeeKes,
    }),
  }));
  assert.ok(codes(missingRent).includes("price_missing"));

  // Denylist / duplicate protections apply to auto-filled submissions too.
  const denied = evaluateListingAudit(input({
    agent: cleanAgent,
    listing: listing({
      title: parsed.title,
      unitType: "1br",
      eldoretArea: "Kisumu Road",
      monthlyRentKes: 15000,
      viewingFeeKes: 500,
    }),
    oembed: { author_unique_id: "cribhunterseldoret", author_nickname: "Crib Hunters Eldoret" },
  }));
  assert.equal(denied.auditStatus, "blocked");
  assert.ok(codes(denied).includes("denylist_hit"));
});

test("share target manifest and preview endpoints are wired, authenticated and save-free", () => {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, "public/manifest.webmanifest"), "utf8")) as {
    share_target?: { action?: string; method?: string; params?: Record<string, string> };
  };
  assert.equal(manifest.share_target?.action, "/scout?shared=1");
  assert.equal(manifest.share_target?.method, "GET");
  assert.deepEqual(manifest.share_target?.params, { title: "title", text: "text", url: "url" });

  const scoutRoute = readFileSync(path.join(ROOT, "src/app/api/scout/parse-tiktok/route.ts"), "utf8");
  const marketRoute = readFileSync(path.join(ROOT, "src/app/api/marketplace/parse-tiktok/route.ts"), "utf8");
  assert.match(scoutRoute, /handleParseTikTok/);
  assert.match(marketRoute, /handleParseTikTok/);

  const handler = readFileSync(path.join(ROOT, "src/lib/marketplace/parse-tiktok-server.ts"), "utf8");
  assert.match(handler, /requireRoles\(actor, \["admin", "scout_only"\]/, "preview requires a signed-in scout/agent");
  assert.match(handler, /resolveMarketplaceActor/);
  assert.match(handler, /NO_AGENT_PROFILE/);
  assert.match(handler, /AGENT_SUSPENDED/);
  assert.match(handler, /SCOUT_PROFILE_REQUIRED/, "scout_only isolation is preserved");
  assert.match(handler, /resolveTikTokCaptionPreview/);
  assert.equal(/db\.insert|insert\(propertyListings\)/.test(handler), false, "preview never saves a listing");

  const preview = readFileSync(path.join(ROOT, "src/lib/marketplace/caption-preview.ts"), "utf8");
  assert.match(preview, /fetchTikTokOEmbed/);
  assert.match(preview, /resolveTikTokVideo/);
  assert.match(preview, /mergeParsedCaptions/);
});

test("both listing forms keep manual paste and gain auto-fill, auto-trigger and share handling", () => {
  // One tap now imports the clean MP4 *and* fills the caption fields.
  assert.equal(CAPTION_AUTOFILL_BUTTON, "Auto-fill & import video");
  assert.equal(CAPTION_AUTOFILL_BANNER, "Auto-filled from your TikTok caption — review and tap Publish");

  const shared = readFileSync(path.join(ROOT, "src/components/marketplace/TikTokAutoFill.tsx"), "utf8");
  assert.match(shared, /CAPTION_AUTOFILL_BANNER/);
  assert.match(shared, /Monthly rent was not mentioned in the TikTok caption/);
  assert.match(shared, /isEmptyForm/, "auto-trigger only fires for a link pasted into an empty form");
  assert.match(shared, /markTouched/, "edited fields are protected from overwrite");

  const scout = readFileSync(path.join(ROOT, "src/components/scout/ScoutPortal.tsx"), "utf8");
  assert.match(scout, /\/api\/scout\/parse-tiktok/);
  assert.match(scout, /parseTikTokShareParams/);
  assert.match(scout, /setTab\("post"\)/, "a shared TikTok opens the post form");
  assert.match(scout, /TikTokAutoFillButton/);
  assert.match(scout, /TikTokAutoFillBanner/);
  assert.match(scout, /CAPTION_MISSING_RENT_LABEL/, "missing rent is highlighted");
  assert.match(scout, /TikTok video URL/, "manual TikTok field stays");
  assert.match(scout, /\/api\/scout\/listings/, "manual submit path stays");

  const agentWs = readFileSync(path.join(ROOT, "src/components/marketplace/AgentWorkspace.tsx"), "utf8");
  assert.match(agentWs, /\/api\/marketplace\/parse-tiktok/);
  assert.match(agentWs, /parseTikTokShareParams/);
  assert.match(agentWs, /setTab\("new"\)/, "a shared TikTok opens the new-listing form");
  assert.match(agentWs, /TikTokAutoFillButton/);
  assert.match(agentWs, /TikTokAutoFillBanner/);
  assert.match(agentWs, /Paste TikTok video link/, "manual paste source stays");
  assert.match(agentWs, /\/api\/marketplace\/listings/, "manual publish path stays");

  // Shared params survive scout sign-in (the /scout page renders the login
  // form inline, then redirects back with the query string intact).
  const login = readFileSync(path.join(ROOT, "src/components/scout/ScoutLoginForm.tsx"), "utf8");
  assert.match(login, /window\.location\.search/);
});

test("edge scope: scout preview API allowed, agent preview API stays scout-isolated", async () => {
  const { NextRequest } = await import("next/server");
  const { middleware } = await import("../src/middleware");
  const scoutReq = (pathname: string) => new NextRequest(`https://portal.ambuanestrealty.co.ke${pathname}`, {
    headers: { cookie: "ambua_scout_only=1" },
  });
  assert.notEqual(middleware(scoutReq("/api/scout/parse-tiktok")).status, 403);
  assert.equal(middleware(scoutReq("/api/marketplace/parse-tiktok")).status, 403);
  assert.notEqual(middleware(scoutReq("/scout?shared=1&url=https://vm.tiktok.com/ZMabc/")).status, 403);
});


test("scout activation links: hashed single-use 24h tokens, desk contact, no OTP for activation, no payment text", () => {
  const activation = readFileSync(path.join(ROOT, "src/lib/marketplace/scout-activation.ts"), "utf8");
  const activate = readFileSync(path.join(ROOT, "src/app/api/scout/activate/route.ts"), "utf8");
  const register = readFileSync(path.join(ROOT, "src/app/api/scout/register/route.ts"), "utf8");
  const login = readFileSync(path.join(ROOT, "src/app/api/scout/login/route.ts"), "utf8");
  const admin = readFileSync(path.join(ROOT, "src/app/api/marketplace/admin/agents/[id]/route.ts"), "utf8");
  const queue = readFileSync(path.join(ROOT, "src/components/marketplace/AdminQueue.tsx"), "utf8");
  const registrationForm = readFileSync(path.join(ROOT, "src/components/scout/ScoutRegistrationForm.tsx"), "utf8");
  const desk = readFileSync(path.join(ROOT, "src/lib/marketplace/scout-desk.ts"), "utf8");

  // 32-byte random token, hash-only storage, 24h expiry.
  assert.match(activation, /crypto\.randomBytes\(32\)\.toString\("hex"\)/);
  assert.match(activation, /createHash\("sha256"\)/);
  assert.match(activation, /24 \* 60 \* 60 \* 1000/);
  assert.match(activation, /\/scout\/activate\/\$\{rawToken\}/);
  // Strictly single-use: the consume is one conditional UPDATE that clears the hash.
  assert.match(activation, /activationTokenHash: null,\s*activationExpiresAt: null/);
  assert.match(activation, /gt\(marketplaceAgents\.activationExpiresAt, now\)/);
  assert.equal(/Date\.now\(\)|findFirst/.test(activation), false, "consume must be a single atomic UPDATE");

  // Activation is POST-only (prefetchers must not burn the token) and never signs in.
  assert.match(activate, /export async function POST/);
  assert.equal(/export async function GET/.test(activate), false);
  assert.match(activate, /redirect: "\/scout\/login\?activated=1"/);

  // Registration: no OTP, the raw link is never returned to the public caller.
  assert.match(register, /issueScoutActivation\(/);
  assert.equal(/issueScoutVerification|rawToken|activationUrl/.test(register), false);
  assert.match(register, /activationRequired: true/);
  assert.match(registrationForm, /Waiting for your activation link/);

  // Login: unactivated scouts get the desk contact, SKIP bypass still honoured.
  assert.match(login, /ACTIVATION_REQUIRED/);
  assert.match(login, /loginBypassActive/);

  // Admin: fresh link per action, session-gated, audit excludes the raw token.
  assert.match(admin, /action === "activation_link"/);
  assert.match(admin, /requireMarketplaceAdmin/);
  assert.match(queue, /Copy Activation Link/);
  assert.match(queue, /Awaiting activation/);

  // Guardrails: desk line exact; no Till or viewing-fee text in the new scout surfaces.
  assert.equal(desk.includes('"0722712935"'), true);
  for (const source of [activation, activate, admin, queue, registrationForm]) {
    assert.equal(/9597373|Beavon Atambo|viewing fee/i.test(source), false);
  }
});
