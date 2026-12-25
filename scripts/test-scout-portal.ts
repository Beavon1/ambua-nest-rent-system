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
import { listingPatchSchema } from "../src/lib/marketplace/listing-input";
import type { ActorContext } from "../src/lib/rbac";
import { canManageListing } from "../src/lib/marketplace/policy";
import { adminMarketplaceAgentDto, marketplaceAgentDto } from "../src/lib/marketplace/dto";
import { normalizeKenyanPhone } from "../src/lib/phone";
import { readdirSync, statSync } from "node:fs";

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
  const allowed = new Set(["src/db/bootstrap.ts", "drizzle/0000_baseline_schema.sql", "drizzle/0018_platform_billing_security.sql", "drizzle/meta/0000_snapshot.json", "sql/002_phase2_upgrades.sql", "docs/platform-billing.md"]);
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
