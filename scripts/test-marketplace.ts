/**
 * Eldoret Video Marketplace & WhatsApp auto-matcher — unit tests.
 * No database needed. Run: npm run test:marketplace
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import path from "node:path";
import crypto from "node:crypto";
import { canonicalArea, formatListingCode, isListingCode, UNIT_TYPES } from "../src/lib/marketplace/constants";
import { buildHousesUrl, filterListings, matchesListingFilters, normalizeUnitTypeInput, parseListingFilters } from "../src/lib/marketplace/filters";
import { parseBudgetKes, parseHouseHuntIntent } from "../src/lib/marketplace/intent-parser";
import { canManageListing, canModerate, decidePublish, validateUnitType } from "../src/lib/marketplace/policy";
import { computeHubSignature, verifyHubSignature, verifyWebhookChallenge } from "../src/lib/marketplace/whatsapp-signature";
import {
  composeMatchReply,
  composeNoMatchReply,
  extractInboundTextMessages,
  processInboundWhatsAppMessage,
  type InboundTextMessage,
  type MatchedListing,
  type MatcherStore,
  type MatchOutcome,
} from "../src/lib/marketplace/matcher";
import { amzTimestamp, buildObjectKey, presignUrl, validateUpload } from "../src/lib/marketplace/r2";
import { isAllowedOrigin } from "../src/lib/marketplace/cors";
import {
  normalizeTikTokHandle,
  parseTikTokVideoLink,
  resolveTikTokVideo,
  tiktokEmbedUrl,
  tiktokProfileUrl,
  tiktokVideoUrl,
} from "../src/lib/marketplace/tiktok";
import { planListingMedia } from "../src/lib/marketplace/listing-media";
import { listingInputSchema } from "../src/lib/marketplace/listing-input";
import { normalizeAgentKey } from "../src/lib/marketplace/filters";

const ROOT = path.resolve(__dirname, "..");
const MIGRATION = path.join(ROOT, "drizzle", "0020_video_marketplace.sql");
const MIGRATION_TIKTOK = path.join(ROOT, "drizzle", "0021_tiktok_integration.sql");

// ---------------------------------------------------------------------------
// 1. DDL idempotency
// ---------------------------------------------------------------------------

test("migration 0020: every CREATE TABLE / INDEX is IF NOT EXISTS and constraints are guarded", () => {
  const sql = readFileSync(MIGRATION, "utf8");
  for (const table of ["marketplace_agents", "property_listings", "house_requests", "whatsapp_inbound_log"]) {
    assert.match(sql, new RegExp(`CREATE TABLE IF NOT EXISTS "${table}"`), `${table} must be created with IF NOT EXISTS`);
  }
  assert.equal((sql.match(/^CREATE\s+TABLE\s+"/gim) ?? []).length, 0, "no bare CREATE TABLE");
  assert.equal((sql.match(/^CREATE\s+(UNIQUE\s+)?INDEX\s+"/gim) ?? []).length, 0, "no bare CREATE INDEX");
  const constraintCount = (sql.match(/ADD CONSTRAINT/g) ?? []).length;
  const guardCount = (sql.match(/conrelid = to_regclass\('public\.[a-z_]+'\)/g) ?? []).length;
  assert.ok(constraintCount >= 5, "unit type / availability / moderation / status CHECKs present");
  assert.equal(guardCount, constraintCount, "every ADD CONSTRAINT has a conname + conrelid guard");
  // The seed must be replayable too.
  assert.match(sql, /ON CONFLICT \("id"\) DO UPDATE/);
  assert.match(sql, /'254722712935'/, "Beavon Atambo's number is the seeded primary agent");
  // Single rooms are not in the CHECK list.
  assert.doesNotMatch(sql, /'single_room'|'single'/);
});

test("migration 0020 passes the repository's DDL idempotency guard", () => {
  const output = execFileSync(process.execPath, [path.join(ROOT, "scripts", "check-ddl-idempotency.mjs")], { cwd: ROOT, encoding: "utf8" });
  assert.match(output, /DDL idempotency check passed/);
});

test("bootstrap mirrors migration 0020 tables", () => {
  const bootstrap = readFileSync(path.join(ROOT, "src", "db", "bootstrap.ts"), "utf8");
  for (const table of ["marketplace_agents", "property_listings", "house_requests", "whatsapp_inbound_log"]) {
    assert.match(bootstrap, new RegExp(`CREATE TABLE IF NOT EXISTS ${table} \\(`), `bootstrap creates ${table}`);
  }
  assert.match(bootstrap, /'ambua-nest-primary-agent'/);
});

// ---------------------------------------------------------------------------
// 2. Unverified agent publishing block + ownership
// ---------------------------------------------------------------------------

test("only verified agents publish live; pending and suspended stay pending", () => {
  assert.deepEqual(decidePublish({ id: "a1", verificationStatus: "verified" }), { allowed: true, moderationStatus: "live" });
  const pending = decidePublish({ id: "a2", verificationStatus: "pending" });
  assert.equal(pending.allowed, false);
  assert.equal(pending.moderationStatus, "pending");
  const suspended = decidePublish({ id: "a3", verificationStatus: "suspended" });
  assert.equal(suspended.allowed, false);
  assert.equal(suspended.moderationStatus, "pending");
  assert.match(suspended.reason, /suspended/i);
  const none = decidePublish(null);
  assert.equal(none.allowed, false);
});

test("agents only manage their own listings; the platform admin manages all", () => {
  const listing = { agentId: "agent-A" };
  assert.equal(canManageListing({ agentId: "agent-A", isPlatformAdmin: false }, listing), true);
  assert.equal(canManageListing({ agentId: "agent-B", isPlatformAdmin: false }, listing), false);
  assert.equal(canManageListing({ agentId: "", isPlatformAdmin: false }, listing), false);
  assert.equal(canManageListing({ agentId: "", isPlatformAdmin: true }, listing), true);
  assert.equal(canModerate({ agentId: "agent-A", isPlatformAdmin: false }), false);
  assert.equal(canModerate({ agentId: "", isPlatformAdmin: true }), true);
});

test("single-room listings are rejected explicitly", () => {
  for (const raw of ["single", "single_room", "single-room", "Single Room", "room"]) {
    const result = validateUnitType(raw);
    assert.equal(result.ok, false, raw);
    if (!result.ok) assert.match(result.error, /not accepted|must be one of/i);
  }
  for (const unit of UNIT_TYPES) {
    const result = validateUnitType(unit);
    assert.equal(result.ok, true, unit);
  }
  // Expanded categories (0026): studio is now a valid category mapping to
  // the legacy bedsitter storage bucket; single rooms above stay rejected.
  const studio = validateUnitType("studio");
  assert.equal(studio.ok, true);
  if (studio.ok) {
    assert.equal(studio.unitCategory, "STUDIO");
    assert.equal(studio.unitType, "bedsitter");
  }
});

// ---------------------------------------------------------------------------
// 3. Listing filters
// ---------------------------------------------------------------------------

const SAMPLE: Array<MatchedListing & { moderationStatus: string; agentVerificationStatus: string }> = [
  { id: "1", listingCode: "ANR-ELD-001", title: "Bright bedsitter near Langas stage", unitType: "bedsitter", eldoretArea: "Langas", monthlyRentKes: 6000, depositKes: 6000, availabilityStatus: "available", agentName: "Ambua Nest Realty", agentPhone: "254722712935", lastConfirmedAt: new Date().toISOString(), moderationStatus: "live", agentVerificationStatus: "verified" },
  { id: "2", listingCode: "ANR-ELD-002", title: "1BR Kapsoya with balcony", unitType: "1br", eldoretArea: "Kapsoya", monthlyRentKes: 12000, depositKes: 12000, availabilityStatus: "available", agentName: "Ambua Nest Realty", agentPhone: "254722712935", lastConfirmedAt: new Date().toISOString(), moderationStatus: "live", agentVerificationStatus: "verified" },
  { id: "3", listingCode: "ANR-ELD-003", title: "2BR Elgon View", unitType: "2br", eldoretArea: "Elgon View", monthlyRentKes: 25000, depositKes: 25000, availabilityStatus: "taken", agentName: "Ambua Nest Realty", agentPhone: "254722712935", lastConfirmedAt: new Date().toISOString(), moderationStatus: "live", agentVerificationStatus: "verified" },
  { id: "4", listingCode: "ANR-ELD-004", title: "1BR Langas (unverified scout)", unitType: "1br", eldoretArea: "Langas", monthlyRentKes: 9000, depositKes: 9000, availabilityStatus: "available", agentName: "Scout", agentPhone: "254700000000", lastConfirmedAt: new Date().toISOString(), moderationStatus: "pending", agentVerificationStatus: "pending" },
  { id: "5", listingCode: "ANR-ELD-005", title: "Shop Town CBD", unitType: "commercial_shop", eldoretArea: "Town/CBD", monthlyRentKes: 30000, depositKes: 60000, availabilityStatus: "available", agentName: "Ambua Nest Realty", agentPhone: "254722712935", lastConfirmedAt: new Date().toISOString(), moderationStatus: "live", agentVerificationStatus: "verified" },
];

test("parseListingFilters normalises type / area / rent / code and clamps paging", () => {
  const params = new URLSearchParams("type=one%20bedroom&area=langas,kapsoya,nowhere&max_rent=12,000&code=anr-eld-002&limit=999&offset=-4");
  const filters = parseListingFilters(params);
  assert.equal(filters.unitType, "1br");
  assert.deepEqual(filters.areas, ["Langas", "Kapsoya"]);
  assert.equal(filters.maxRentKes, 12000);
  assert.equal(filters.code, "ANR-ELD-002");
  assert.equal(filters.limit, 50);
  assert.equal(filters.offset, 0);
  assert.equal(filters.availability, "available");
  assert.equal(parseListingFilters(new URLSearchParams("type=single")).unitType, "");
  assert.equal(normalizeUnitTypeInput("Commercial Shop"), "commercial_shop");
  assert.equal(normalizeUnitTypeInput("2 Bedroom"), "2br");
});

test("filterListings: unit type, area, budget, availability and verification all apply", () => {
  assert.deepEqual(filterListings(SAMPLE, {}).map((l) => l.id), ["1", "2", "5"], "default = available + live + verified only");
  assert.deepEqual(filterListings(SAMPLE, { unitType: "1br" }).map((l) => l.id), ["2"], "unverified scout's 1BR is excluded");
  assert.deepEqual(filterListings(SAMPLE, { areas: ["Langas"] }).map((l) => l.id), ["1"]);
  assert.deepEqual(filterListings(SAMPLE, { maxRentKes: 10000 }).map((l) => l.id), ["1"]);
  assert.deepEqual(filterListings(SAMPLE, { availability: "all" }).map((l) => l.id), ["1", "2", "3", "5"], "taken listing shows with availability=all");
  assert.deepEqual(filterListings(SAMPLE, { code: "ANR-ELD-003", availability: "all" }).map((l) => l.id), ["3"]);
  assert.equal(matchesListingFilters(SAMPLE[4], { unitType: "commercial_shop", areas: ["Town/CBD"], maxRentKes: 30000 }), true);
  assert.equal(matchesListingFilters(SAMPLE[4], { unitType: "commercial_shop", maxRentKes: 29999 }), false);
});

test("listing codes and houses URLs", () => {
  assert.equal(formatListingCode(1), "ANR-ELD-001");
  assert.equal(formatListingCode(42), "ANR-ELD-042");
  assert.equal(formatListingCode(1234), "ANR-ELD-1234");
  assert.equal(isListingCode("ANR-ELD-001"), true);
  assert.equal(isListingCode("ANR-ELD-1"), false);
  assert.equal(canonicalArea("west indies"), "West Indies");
  assert.equal(canonicalArea("CBD"), "Town/CBD");
  assert.equal(canonicalArea("Nairobi"), "");
  assert.equal(
    buildHousesUrl("https://www.ambuanestrealty.co.ke", { unitType: "1br", areas: ["Langas", "Kapsoya"], maxRentKes: 12000 }),
    "https://www.ambuanestrealty.co.ke/houses?type=1br&area=Langas%2CKapsoya&max_rent=12000"
  );
  assert.equal(buildHousesUrl("https://www.ambuanestrealty.co.ke/", { code: "ANR-ELD-001" }), "https://www.ambuanestrealty.co.ke/houses?code=ANR-ELD-001");
});

// ---------------------------------------------------------------------------
// 4. WhatsApp keyword / budget parser
// ---------------------------------------------------------------------------

test("budget parser: 10k, 15,000, ksh 12000, ranges, ignores phone numbers", () => {
  assert.equal(parseBudgetKes("bedsitter langas 10k"), 10000);
  assert.equal(parseBudgetKes("1 bedroom under 15,000"), 15000);
  assert.equal(parseBudgetKes("ksh 12000 kapsoya"), 12000);
  assert.equal(parseBudgetKes("budget 8500"), 8500);
  assert.equal(parseBudgetKes("between 10k and 15k"), 15000);
  assert.equal(parseBudgetKes("2.5k bedsitter"), 2500);
  assert.equal(parseBudgetKes("call me on 0722712935"), 0);
  assert.equal(parseBudgetKes("2br elgon view"), 0);
  assert.equal(parseBudgetKes("20000/= two bedroom"), 20000);
});

test("intent parser: unit size, neighbourhood keywords and budget", () => {
  const a = parseHouseHuntIntent("Nataka 1 bedroom Langas 10k");
  assert.equal(a.unitType, "1br");
  assert.deepEqual(a.areas, ["Langas"]);
  assert.equal(a.maxBudgetKes, 10000);
  assert.equal(a.isGreeting, false);

  const b = parseHouseHuntIntent("Two bedroom in Elgon View or West Indies under 25,000");
  assert.equal(b.unitType, "2br");
  assert.deepEqual(b.areas.sort(), ["Elgon View", "West Indies"]);
  assert.equal(b.maxBudgetKes, 25000);

  const c = parseHouseHuntIntent("Shop kisumu road");
  assert.equal(c.unitType, "commercial_shop");
  assert.deepEqual(c.areas, ["Kisumu Road"]);

  const d = parseHouseHuntIntent("bedsitter pioneer / annex / racecourse");
  assert.equal(d.unitType, "bedsitter");
  assert.deepEqual(d.areas.sort(), ["Annex", "Pioneer", "Racecourse"]);

  const e = parseHouseHuntIntent("2BR town cbd 30k");
  assert.equal(e.unitType, "2br");
  assert.deepEqual(e.areas, ["Town/CBD"]);

  const f = parseHouseHuntIntent("3 bedroom kapsoya");
  assert.equal(f.unitType, "3br_plus");

  const g = parseHouseHuntIntent("Hi");
  assert.equal(g.isGreeting, true);
  assert.equal(g.unitType, "");

  const h = parseHouseHuntIntent("Is ANR-ELD-007 still available?");
  assert.deepEqual(h.listingCodes, ["ANR-ELD-007"]);
  assert.equal(h.isGreeting, false);

  // "transaction" must not match the "Action" estate.
  const i = parseHouseHuntIntent("my transaction failed, 1br kimumu");
  assert.deepEqual(i.areas, ["Kimumu"]);
});

// ---------------------------------------------------------------------------
// 5. HMAC signature + verify handshake
// ---------------------------------------------------------------------------

test("X-Hub-Signature-256: valid passes, tampered / wrong secret / missing fail closed", () => {
  const secret = "test-app-secret";
  const body = JSON.stringify({ object: "whatsapp_business_account", entry: [] });
  const header = computeHubSignature(body, secret);
  assert.equal(header, "sha256=" + crypto.createHmac("sha256", secret).update(body).digest("hex"));
  assert.equal(verifyHubSignature(body, header, secret), true);
  assert.equal(verifyHubSignature(body + " ", header, secret), false, "tampered body");
  assert.equal(verifyHubSignature(body, header, "other-secret"), false, "wrong secret");
  assert.equal(verifyHubSignature(body, header.replace("sha256=", "sha1="), secret), false, "wrong algorithm prefix");
  assert.equal(verifyHubSignature(body, "", secret), false, "missing header");
  assert.equal(verifyHubSignature(body, header, ""), false, "no secret configured");
  assert.equal(verifyHubSignature(body, "sha256=abc", secret), false, "short header");
});

test("GET verification handshake", () => {
  const ok = verifyWebhookChallenge(new URLSearchParams("hub.mode=subscribe&hub.verify_token=tok&hub.challenge=12345"), "tok");
  assert.deepEqual(ok, { ok: true, challenge: "12345" });
  assert.deepEqual(verifyWebhookChallenge(new URLSearchParams("hub.mode=subscribe&hub.verify_token=bad&hub.challenge=1"), "tok"), { ok: false });
  assert.deepEqual(verifyWebhookChallenge(new URLSearchParams("hub.mode=unsubscribe&hub.verify_token=tok&hub.challenge=1"), "tok"), { ok: false });
  assert.deepEqual(verifyWebhookChallenge(new URLSearchParams("hub.mode=subscribe&hub.verify_token=&hub.challenge=1"), ""), { ok: false });
});

// ---------------------------------------------------------------------------
// 6. Auto-matcher pipeline + duplicate message_id replay protection
// ---------------------------------------------------------------------------

function memoryStore(listings = SAMPLE) {
  const seen = new Set<string>();
  const outcomes = new Map<string, MatchOutcome>();
  const houseRequests: string[] = [];
  const store: MatcherStore = {
    async claimMessage(message: InboundTextMessage) {
      if (seen.has(message.messageId)) return false;
      seen.add(message.messageId);
      return true;
    },
    async findMatches(filters, limit) {
      return filterListings(listings, filters).slice(0, limit);
    },
    async recordOutcome(messageId, outcome) {
      outcomes.set(messageId, outcome);
    },
    async createHouseRequest(input) {
      houseRequests.push(input.clientPhone);
    },
  };
  return { store, seen, outcomes, houseRequests };
}

function fakeSender() {
  const sent: Array<{ to: string; body: string }> = [];
  return {
    sent,
    sender: {
      async sendText(to: string, body: string) {
        sent.push({ to, body });
        return { ok: true, waMessageId: `wamid.out.${sent.length}` };
      },
    },
  };
}

test("matcher replies with top 3 houses, video links and a filtered search URL", async () => {
  const { store, outcomes } = memoryStore();
  const { sender, sent } = fakeSender();
  const outcome = await processInboundWhatsAppMessage(
    { messageId: "wamid.1", fromPhone: "254711000111", text: "bedsitter or 1 bedroom langas kapsoya under 15k" },
    { store, sender, publicSiteUrl: "https://www.ambuanestrealty.co.ke" }
  );
  assert.equal(outcome.kind, "matches");
  assert.equal(outcome.replyStatus, "sent");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, "254711000111");
  assert.match(sent[0].body, /https:\/\/www\.ambuanestrealty\.co\.ke\/houses\?code=ANR-ELD-002/);
  assert.match(sent[0].body, /KES 12,000\/month/);
  assert.match(sent[0].body, /Verified agent: Ambua Nest Realty/);
  assert.match(sent[0].body, /houses\?type=1br&area=(?:Langas%2CKapsoya|Kapsoya%2CLangas)&max_rent=15000/);
  assert.ok(outcomes.get("wamid.1"));
  assert.deepEqual(outcomes.get("wamid.1")!.matchedListingIds, ["2"]);
});

test("matcher caps replies at 3 listings", () => {
  const many: MatchedListing[] = Array.from({ length: 6 }, (_, i) => ({ ...SAMPLE[0], id: String(i), listingCode: formatListingCode(i + 10) }));
  const intent = parseHouseHuntIntent("bedsitter langas");
  const body = composeMatchReply(intent, many.slice(0, 3));
  assert.equal((body.match(/houses\?code=/g) ?? []).length, 3);
  assert.match(body, /^Top 3 available/);
});

test("no match → fallback House Request link and a saved lead", async () => {
  const { store, houseRequests } = memoryStore();
  const { sender, sent } = fakeSender();
  const outcome = await processInboundWhatsAppMessage(
    { messageId: "wamid.2", fromPhone: "254711000222", text: "3 bedroom kahoya 20k", profileName: "Jane" },
    { store, sender }
  );
  assert.equal(outcome.kind, "no_match");
  assert.match(sent[0].body, /Post a House Request/);
  assert.match(sent[0].body, /houses\?type=3br_plus&area=Kahoya&max_rent=20000#request/);
  assert.deepEqual(houseRequests, ["254711000222"]);
  assert.match(composeNoMatchReply(parseHouseHuntIntent("shop")), /houses\?type=commercial_shop#request/);
});

test("greeting → help menu; listing code → availability answer", async () => {
  const { store } = memoryStore();
  const { sender, sent } = fakeSender();
  const hi = await processInboundWhatsAppMessage({ messageId: "wamid.3", fromPhone: "254711000333", text: "Habari" }, { store, sender });
  assert.equal(hi.kind, "greeting");
  assert.match(sent[0].body, /Karibu Ambua Nest Realty/);
  const check = await processInboundWhatsAppMessage({ messageId: "wamid.4", fromPhone: "254711000333", text: "ANR-ELD-003 bado iko?" }, { store, sender });
  assert.equal(check.kind, "availability");
  assert.match(sent[1].body, /ANR-ELD-003 — 2BR Elgon View: ❌ TAKEN/);
});

test("duplicate message_id (Meta retry) is acknowledged without a second reply", async () => {
  const { store, outcomes } = memoryStore();
  const { sender, sent } = fakeSender();
  const message = { messageId: "wamid.dup", fromPhone: "254711000444", text: "1br kapsoya 12k" };
  const first = await processInboundWhatsAppMessage(message, { store, sender });
  const second = await processInboundWhatsAppMessage(message, { store, sender });
  const third = await processInboundWhatsAppMessage({ ...message, text: "changed text, same id" }, { store, sender });
  assert.equal(first.duplicate, false);
  assert.equal(second.duplicate, true);
  assert.equal(second.kind, "duplicate");
  assert.equal(third.duplicate, true);
  assert.equal(sent.length, 1, "exactly one WhatsApp reply for three deliveries");
  assert.equal(outcomes.size, 1);
});

test("extractInboundTextMessages reads Meta payloads and ignores statuses/media", () => {
  const body = {
    object: "whatsapp_business_account",
    entry: [
      {
        changes: [
          {
            value: {
              contacts: [{ wa_id: "254711000555", profile: { name: "Otieno" } }],
              messages: [
                { id: "wamid.a", from: "254711000555", type: "text", text: { body: "2br langas" } },
                { id: "wamid.b", from: "254711000555", type: "image", image: { id: "x" } },
                { id: "", from: "254711000555", type: "text", text: { body: "no id" } },
              ],
              statuses: [{ id: "wamid.out", status: "delivered" }],
            },
          },
        ],
      },
    ],
  };
  const messages = extractInboundTextMessages(body);
  assert.equal(messages.length, 1);
  assert.deepEqual(messages[0], { messageId: "wamid.a", fromPhone: "254711000555", text: "2br langas", profileName: "Otieno" });
  assert.deepEqual(extractInboundTextMessages(null), []);
});

// ---------------------------------------------------------------------------
// 7. R2 upload validation + SigV4 presign
// ---------------------------------------------------------------------------

test("upload validation: strict MIME + size", () => {
  assert.equal(validateUpload({ kind: "video", contentType: "video/mp4", sizeBytes: 50 * 1024 * 1024 }).ok, true);
  assert.equal(validateUpload({ kind: "video", contentType: "video/quicktime", sizeBytes: 1000 }).extension, "mov");
  assert.equal(validateUpload({ kind: "video", contentType: "video/x-msvideo", sizeBytes: 1000 }).ok, false, "AVI rejected");
  assert.equal(validateUpload({ kind: "video", contentType: "video/mp4", sizeBytes: 201 * 1024 * 1024 }).ok, false, "over 200 MB");
  assert.equal(validateUpload({ kind: "image", contentType: "image/png", sizeBytes: 1000 }).ok, false, "PNG rejected");
  assert.equal(validateUpload({ kind: "image", contentType: "image/webp", sizeBytes: 1000 }).ok, true);
  assert.equal(validateUpload({ kind: "image", contentType: "image/jpeg", sizeBytes: 9 * 1024 * 1024 }).ok, false, "over 8 MB");
  assert.equal(validateUpload({ kind: "document", contentType: "application/pdf", sizeBytes: 10 }).ok, false);
  assert.match(buildObjectKey("agent_abc", "video", "mp4", new Date("2026-12-25T00:00:00Z")), /^listings\/agent_abc\/2026\/12\/video-[a-f0-9]{24}\.mp4$/);
});

test("SigV4 presign matches the AWS reference vector", () => {
  // AWS "Signature Version 4 — query string" example (GET, us-east-1, 86400s).
  const url = presignUrl({
    method: "GET",
    host: "examplebucket.s3.amazonaws.com",
    path: "/test.txt",
    accessKeyId: "AKIAIOSFODNN7EXAMPLE",
    secretAccessKey: "wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY",
    region: "us-east-1",
    service: "s3",
    expiresSeconds: 86400,
    now: new Date("2013-05-24T00:00:00Z"),
  });
  assert.match(url, /X-Amz-Signature=aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404$/);
  assert.deepEqual(amzTimestamp(new Date("2013-05-24T00:00:00Z")), { amzDate: "20130524T000000Z", dateStamp: "20130524" });
  const put = presignUrl({
    method: "PUT",
    host: "acct.r2.cloudflarestorage.com",
    path: "/bucket/listings/a/video.mp4",
    accessKeyId: "k",
    secretAccessKey: "s",
    expiresSeconds: 900,
    headers: { "content-type": "video/mp4" },
  });
  assert.match(put, /X-Amz-SignedHeaders=content-type%3Bhost/);
  assert.match(put, /X-Amz-Credential=k%2F\d{8}%2Fauto%2Fs3%2Faws4_request/);
});

// ---------------------------------------------------------------------------
// 8. CORS allowlist
// ---------------------------------------------------------------------------

test("CORS: only www + portal origins are allowed", () => {
  const allowed = ["https://www.ambuanestrealty.co.ke", "https://portal.ambuanestrealty.co.ke"];
  assert.equal(isAllowedOrigin("https://www.ambuanestrealty.co.ke", allowed), true);
  assert.equal(isAllowedOrigin("https://portal.ambuanestrealty.co.ke/", allowed), true);
  assert.equal(isAllowedOrigin("https://evil.example.com", allowed), false);
  assert.equal(isAllowedOrigin("https://www.ambuanestrealty.co.ke.evil.com", allowed), false);
  assert.equal(isAllowedOrigin(null, allowed), false);
});

// ---------------------------------------------------------------------------
// 9. TikTok integration (migration 0021)
// ---------------------------------------------------------------------------

test("migration 0021: additive, replayable, every CHECK guarded on conname + conrelid", () => {
  const sql = readFileSync(MIGRATION_TIKTOK, "utf8");
  assert.match(sql, /ALTER TABLE "marketplace_agents" ADD COLUMN IF NOT EXISTS "tiktok_handle" TEXT NULL/);
  assert.match(sql, /ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "tiktok_video_url" TEXT NULL/);
  assert.match(sql, /ALTER TABLE "property_listings" ADD COLUMN IF NOT EXISTS "tiktok_video_id" TEXT NULL/);
  assert.equal((sql.match(/ADD COLUMN(?! IF NOT EXISTS)/g) ?? []).length, 0, "no bare ADD COLUMN");
  assert.equal((sql.match(/ADD CONSTRAINT/g) ?? []).length, 3);
  assert.equal((sql.match(/conrelid = to_regclass\('public\.[a-z_]+'\)/g) ?? []).length, 3);
  assert.doesNotMatch(sql, /DROP |RENAME /i, "additive only");
});

test("bootstrap and schema.ts mirror migration 0021", () => {
  const bootstrap = readFileSync(path.join(ROOT, "src", "db", "bootstrap.ts"), "utf8");
  assert.match(bootstrap, /ALTER TABLE marketplace_agents ADD COLUMN IF NOT EXISTS tiktok_handle TEXT NULL/);
  assert.match(bootstrap, /ALTER TABLE property_listings ADD COLUMN IF NOT EXISTS tiktok_video_id TEXT NULL/);
  assert.match(bootstrap, /chk_property_listings_single_media/);
  const schema = readFileSync(path.join(ROOT, "src", "db", "schema.ts"), "utf8");
  assert.match(schema, /tiktokHandle: text\("tiktok_handle"\)/);
  assert.match(schema, /tiktokVideoId: text\("tiktok_video_id"\)/);
  assert.match(schema, /tiktokVideoUrl: text\("tiktok_video_url"\)/);
});

test("TikTok handles: @, bare, and profile URLs normalise; junk is rejected; empty disconnects", () => {
  assert.equal(normalizeTikTokHandle("@ambuanestrealty"), "ambuanestrealty");
  assert.equal(normalizeTikTokHandle("  ambua.nest_1  "), "ambua.nest_1");
  assert.equal(normalizeTikTokHandle("https://www.tiktok.com/@Ambua_Nest/"), "Ambua_Nest");
  assert.equal(normalizeTikTokHandle("tiktok.com/@ambuanestrealty?lang=en"), "ambuanestrealty");
  assert.equal(normalizeTikTokHandle("@@double"), "double");
  assert.equal(normalizeTikTokHandle(""), "", "empty = disconnect");
  assert.equal(normalizeTikTokHandle("a"), null, "too short");
  assert.equal(normalizeTikTokHandle("x".repeat(25)), null, "too long");
  assert.equal(normalizeTikTokHandle("bad handle!"), null);
  assert.equal(normalizeTikTokHandle("https://evil.example.com/@name"), null);
  assert.equal(normalizeTikTokHandle(42), null);
  assert.equal(tiktokProfileUrl("ambuanestrealty"), "https://www.tiktok.com/@ambuanestrealty");
  assert.equal(tiktokProfileUrl(null), "");
});

test("TikTok embed + canonical URLs are exact", () => {
  assert.equal(tiktokEmbedUrl("7312345678901234567"), "https://www.tiktok.com/player/v1/7312345678901234567?controls=1&rel=0");
  assert.equal(tiktokEmbedUrl("abc"), "", "non-numeric ids never reach an iframe");
  assert.equal(tiktokEmbedUrl(null), "");
  assert.equal(tiktokVideoUrl("7312345678901234567", "ambuanestrealty"), "https://www.tiktok.com/@ambuanestrealty/video/7312345678901234567");
  assert.equal(tiktokVideoUrl("7312345678901234567"), "https://www.tiktok.com/video/7312345678901234567");
});

test("TikTok link parser: canonical post URLs (with and without handle) and share hosts", () => {
  const id = "7312345678901234567";
  assert.deepEqual(parseTikTokVideoLink(`https://www.tiktok.com/@ambuanestrealty/video/${id}`), { kind: "canonical", handle: "ambuanestrealty", videoId: id });
  assert.deepEqual(parseTikTokVideoLink(`https://m.tiktok.com/@a.b_c/video/${id}/?is_from_webapp=1`), { kind: "canonical", handle: "a.b_c", videoId: id });
  assert.deepEqual(parseTikTokVideoLink(`tiktok.com/video/${id}`), { kind: "canonical", handle: "", videoId: id });
  assert.deepEqual(parseTikTokVideoLink(`http://www.tiktok.com/v/${id}.html`), { kind: "canonical", handle: "", videoId: id });
  assert.deepEqual(parseTikTokVideoLink("  https://vm.tiktok.com/ZMabc123/  "), { kind: "short", url: "https://vm.tiktok.com/ZMabc123/" });
  assert.deepEqual(parseTikTokVideoLink("https://vt.tiktok.com/ZSxyz/"), { kind: "short", url: "https://vt.tiktok.com/ZSxyz/" });
  assert.deepEqual(parseTikTokVideoLink("https://www.tiktok.com/t/ZTabc123/"), { kind: "short", url: "https://www.tiktok.com/t/ZTabc123/" });
});

test("TikTok link parser rejects look-alike hosts, profiles, non-numeric ids and credentials", () => {
  const bad = [
    "",
    "   ",
    "https://www.tiktok.com.evil.example/@a/video/7312345678901234567",
    "https://faketiktok.com/@a/video/7312345678901234567",
    "https://youtube.com/watch?v=abc",
    "https://user:pass@www.tiktok.com/@a/video/7312345678901234567",
    "https://www.tiktok.com:8443/@a/video/7312345678901234567",
    "https://www.tiktok.com/@ambuanestrealty",
    "https://www.tiktok.com/@a/video/notanumber",
    "https://www.tiktok.com/@a/video/123",
    "javascript:alert(1)",
    "x".repeat(700),
  ];
  for (const raw of bad) {
    assert.equal(parseTikTokVideoLink(raw).kind, "invalid", raw.slice(0, 60));
  }
});

function fakeFetch(script: Array<{ status: number; location?: string } | Error>): { fetchImpl: typeof fetch; calls: string[] } {
  const calls: string[] = [];
  let index = 0;
  const fetchImpl = (async (input: string | URL | Request) => {
    calls.push(String(input));
    const step = script[Math.min(index, script.length - 1)];
    index += 1;
    if (step instanceof Error) throw step;
    const headers = new Headers();
    if (step.location) headers.set("location", step.location);
    return new Response(null, { status: step.status, headers });
  }) as typeof fetch;
  return { fetchImpl, calls };
}

test("share links resolve on the server to the canonical video (manual redirects, TikTok hosts only)", async () => {
  const id = "7312345678901234567";
  const ok = fakeFetch([{ status: 301, location: `https://www.tiktok.com/@ambuanestrealty/video/${id}?_r=1` }]);
  const resolved = await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", ok.fetchImpl);
  assert.deepEqual(resolved, { ok: true, videoId: id, handle: "ambuanestrealty", videoUrl: `https://www.tiktok.com/@ambuanestrealty/video/${id}` });
  assert.equal(ok.calls[0], "https://vm.tiktok.com/ZMabc123/");

  // Hop through a second TikTok short host before the canonical URL.
  const twoHops = fakeFetch([
    { status: 302, location: "https://vt.tiktok.com/ZSxyz/" },
    { status: 301, location: `https://m.tiktok.com/v/${id}.html` },
  ]);
  const hopped = await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", twoHops.fetchImpl);
  assert.equal(hopped.ok, true);
  if (hopped.ok) assert.equal(hopped.videoUrl, `https://www.tiktok.com/video/${id}`);
});

test("share links that leave TikTok, loop, or fail are refused", async () => {
  const offHost = fakeFetch([{ status: 302, location: "http://169.254.169.254/latest/meta-data" }]);
  assert.equal((await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", offHost.fetchImpl)).ok, false, "no SSRF pivot");
  const evil = fakeFetch([{ status: 301, location: "https://www.tiktok.com.evil.example/@a/video/7312345678901234567" }]);
  assert.equal((await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", evil.fetchImpl)).ok, false);
  const loop = fakeFetch([{ status: 302, location: "https://vm.tiktok.com/ZMloop/" }]);
  const looped = await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", loop.fetchImpl);
  assert.equal(looped.ok, false);
  assert.ok(loop.calls.length <= 4, "hop limit enforced");
  const down = fakeFetch([new Error("ECONNRESET")]);
  assert.equal((await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", down.fetchImpl)).ok, false);
  const noRedirect = fakeFetch([{ status: 200 }]);
  assert.equal((await resolveTikTokVideo("https://vm.tiktok.com/ZMabc123/", noRedirect.fetchImpl)).ok, false);
  // Canonical links never touch the network.
  const none = fakeFetch([{ status: 500 }]);
  const direct = await resolveTikTokVideo("https://www.tiktok.com/@ab/video/7312345678901234567", none.fetchImpl);
  assert.equal(direct.ok, true);
  assert.equal(none.calls.length, 0);
});

test("listing media: exactly one walkthrough — R2 upload OR TikTok link", async () => {
  const none = { videoUrl: "", tiktokVideoId: null, tiktokVideoUrl: null };
  const id = "7312345678901234567";
  const r2 = await planListingMedia(none, { videoUrl: "https://media.example/listings/a.mp4", tiktokVideoUrl: "" });
  assert.deepEqual(r2, { ok: true, patch: { videoUrl: "https://media.example/listings/a.mp4", tiktokVideoId: null, tiktokVideoUrl: null } });

  const tt = await planListingMedia(none, { videoUrl: "", tiktokVideoUrl: `https://www.tiktok.com/@ambuanestrealty/video/${id}` });
  assert.deepEqual(tt, { ok: true, patch: { videoUrl: "", tiktokVideoId: id, tiktokVideoUrl: `https://www.tiktok.com/@ambuanestrealty/video/${id}` } });

  const both = await planListingMedia(none, { videoUrl: "https://media.example/a.mp4", tiktokVideoUrl: `https://www.tiktok.com/@a/video/${id}` });
  assert.equal(both.ok, false);
  if (!both.ok) assert.equal(both.code, "MEDIA_CONFLICT");

  const neither = await planListingMedia(none, { videoUrl: "", tiktokVideoUrl: "" });
  assert.equal(neither.ok, false);
  if (!neither.ok) assert.equal(neither.code, "MEDIA_REQUIRED");

  const junk = await planListingMedia(none, { videoUrl: "", tiktokVideoUrl: "https://www.tiktok.com.evil.example/@a/video/1" });
  assert.equal(junk.ok, false);
  if (!junk.ok) assert.equal(junk.code, "TIKTOK_LINK_INVALID");
});

test("listing media on edit: unchanged fields are kept and switching sources clears the other", async () => {
  const id = "7312345678901234567";
  const tiktokCurrent = { videoUrl: "", tiktokVideoId: id, tiktokVideoUrl: `https://www.tiktok.com/video/${id}` };
  // Editing the title only (no media keys) leaves TikTok alone — the planner is not called in that case,
  // and an explicit undefined means "keep".
  const kept = await planListingMedia(tiktokCurrent, { videoUrl: undefined, tiktokVideoUrl: undefined });
  assert.equal(kept.ok, true);
  if (kept.ok) assert.equal(kept.patch.tiktokVideoId, id);

  // Upload a new R2 video over a TikTok listing → TikTok fields are cleared.
  const toR2 = await planListingMedia(tiktokCurrent, { videoUrl: "https://media.example/new.mp4" });
  assert.equal(toR2.ok, true);
  if (toR2.ok) assert.deepEqual(toR2.patch, { videoUrl: "https://media.example/new.mp4", tiktokVideoId: null, tiktokVideoUrl: null });

  // Swap R2 → TikTok clears the R2 file.
  const r2Current = { videoUrl: "https://media.example/a.mp4", tiktokVideoId: null, tiktokVideoUrl: null };
  const toTikTok = await planListingMedia(r2Current, { tiktokVideoUrl: `https://www.tiktok.com/@ab/video/${id}` });
  assert.equal(toTikTok.ok, true);
  if (toTikTok.ok) assert.equal(toTikTok.patch.videoUrl, "");

  // Removing the only walkthrough is refused.
  const drop = await planListingMedia(tiktokCurrent, { tiktokVideoUrl: "" });
  assert.equal(drop.ok, false);
  if (!drop.ok) assert.equal(drop.code, "MEDIA_REQUIRED");

  // Sending both at once on edit is a conflict.
  const clash = await planListingMedia(r2Current, { videoUrl: "https://media.example/b.mp4", tiktokVideoUrl: `https://www.tiktok.com/@ab/video/${id}` });
  assert.equal(clash.ok, false);
});

test("listing schema accepts a TikTok-only payload and never requires an R2 URL", () => {
  const base = {
    title: "Spacious 1BR with balcony",
    unitType: "1br",
    eldoretArea: "Kapsoya",
    monthlyRentKes: 12000,
    tiktokVideoUrl: "https://www.tiktok.com/@ambuanestrealty/video/7312345678901234567",
  };
  const parsed = listingInputSchema.safeParse(base);
  assert.equal(parsed.success, true);
  assert.equal(listingInputSchema.safeParse({ ...base, videoUrl: "http://insecure.example/a.mp4" }).success, false, "https only");
  assert.equal(listingInputSchema.safeParse({ ...base, videoUrl: "" }).success, true);
  // PATCH uses the partial schema: omitted media keys must stay undefined (not defaulted to "").
  const patch = listingInputSchema.partial().safeParse({ title: "New title here" });
  assert.equal(patch.success, true);
  if (patch.success) {
    assert.equal(patch.data.videoUrl, undefined);
    assert.equal(patch.data.tiktokVideoUrl, undefined);
  }
});

test("agent deep links: ?agent= matches handle, agency name or id ignoring punctuation and case", () => {
  assert.equal(normalizeAgentKey("ambuanestrealty"), "ambuanestrealty");
  assert.equal(normalizeAgentKey("Ambua Nest Realty"), "ambuanestrealty");
  assert.equal(normalizeAgentKey("@AmbuaNest.Realty"), "ambuanestrealty");
  assert.equal(normalizeAgentKey("ambua-nest-primary-agent"), "ambuanestprimaryagent");
  assert.equal(normalizeAgentKey("  "), "");
  assert.equal(normalizeAgentKey(null), "");
  assert.equal(parseListingFilters(new URLSearchParams("agent=Ambua%20Nest%20Realty")).agent, "ambuanestrealty");
  assert.equal(parseListingFilters(new URLSearchParams("")).agent, "");
});

test("agent handles on the marketplace are verified-only and never sent to the public API unnormalised", () => {
  const route = readFileSync(path.join(ROOT, "src", "app", "api", "marketplace", "agents", "route.ts"), "utf8");
  assert.match(route, /TIKTOK_REQUIRES_VERIFICATION/);
  assert.match(route, /mayConnect = existing\.isPlatformAdmin \|\| existing\.agent\?\.verificationStatus === "verified"/);
  const server = readFileSync(path.join(ROOT, "src", "lib", "marketplace", "server.ts"), "utf8");
  assert.match(server, /tiktokHandle: handle/);
  assert.match(server, /tiktokProfileUrl: handle \? tiktokProfileUrl\(handle\) : null/);
});

test("CSP allows only TikTok's embed frame (portal edge + next.config)", () => {
  for (const file of [path.join(ROOT, "src", "middleware.ts"), path.join(ROOT, "next.config.ts")]) {
    const source = readFileSync(file, "utf8");
    assert.match(source, /"frame-src https:\/\/www\.tiktok\.com"/, file);
    assert.doesNotMatch(source, /frame-src \*/, file);
  }
});

test("/houses deep links get server-rendered Open Graph tags", () => {
  const page = readFileSync(path.join(ROOT, "src", "app", "houses", "page.tsx"), "utf8");
  assert.match(page, /export async function generateMetadata/);
  // Canonical ?listing= deep link resolves codes and internal ids alike.
  assert.match(page, /getPublicListingByRef/);
  assert.match(page, /pickParam\(params, "listing"\)/);
  assert.match(page, /getPublicAgentSummary/);
  assert.match(page, /twitter: \{ card: "summary_large_image"/);
  const feed = readFileSync(path.join(ROOT, "src", "components", "marketplace", "HouseFeed.tsx"), "utf8");
  assert.match(feed, /loading="lazy"/);
  assert.match(feed, /tiktokEmbedUrl/);
  assert.match(feed, /buildListingShareUrl/);
});

test("static www bundle: TikTok iframe is lazy and share links use the canonical ?listing= URL", () => {
  const bundle = readFileSync(path.join(ROOT, "www-site", "houses", "index.html"), "utf8");
  assert.match(bundle, /loading="lazy"/);
  assert.match(bundle, /var SHARE_BASE = 'https:\/\/ambuanestrealty\.co\.ke\/houses\/'/);
  assert.match(bundle, /\?listing=/);
  assert.match(bundle, /state\.agent/);
});

