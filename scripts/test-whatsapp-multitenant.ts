/**
 * Multi-tenant WhatsApp routing, OTP step-up, sandbox and RBAC tests.
 *
 * Nothing here needs a database, a Meta account or a Gemini key: every
 * assertion covers a decision that must be right BEFORE any I/O happens, and
 * the file-level guards read the wiring so a refactor cannot quietly bring back
 * a "use the first agency" fallback.
 *
 * Run with: npm run test:assistant-tools (this file is part of that suite)
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import {
  LIVE_SEND_KINDS,
  asksForAccountData,
  matchChannelRoute,
  sandboxBlocksLiveSend,
  sandboxChannelNotice,
  type ChannelRouteCandidate,
} from "../src/lib/whatsapp-channels";
import {
  FORBIDDEN_TOKEN_KEY_ENVS,
  decryptChannelToken,
  decryptChannelTokenResult,
  diagnoseChannelToken,
  encryptChannelToken,
  tokenKeyStatus,
} from "../src/lib/whatsapp-token-crypto";
import {
  WHATSAPP_OTP_MAX_ATTEMPTS,
  decideOtpStepUp,
  evaluateOtpAttempt,
  hashWhatsAppOtpCode,
  looksLikeOtpCode,
  normalizePhoneE164,
  otpChallengeBinding,
  safeEqualHex,
  whatsappOtpKeyStatus,
} from "../src/lib/whatsapp-otp";
import { buildToolDeclarations, TOOL_NAMES } from "../src/lib/assistant/tools";
import { tenantScopeMatches } from "../src/lib/assistant/identity";
import { buildAssistantBranding } from "../src/lib/assistant/branding";
import { buildSystemInstruction } from "../src/lib/assistant/prompt";
import type { AssistantIdentity } from "../src/lib/assistant/identity";

const ROOT = path.resolve(import.meta.dirname, "..");

function channel(
  overrides: Partial<ChannelRouteCandidate> & { id: string; agencyId: string }
): ChannelRouteCandidate {
  return {
    phoneNumberId: "",
    wabaId: "",
    isActive: true,
    isSandboxOnly: false,
    keyVersion: 1,
    hasToken: true,
    ...overrides,
  };
}

function identity(overrides: Partial<AssistantIdentity>): AssistantIdentity {
  return {
    verified: true,
    source: "whatsapp",
    agencyId: "agency-a",
    role: "tenant",
    actorName: "Test Tenant",
    landlordName: "",
    tenantId: "tenant-a1",
    staffUserId: "",
    staffRole: "",
    phone: "+254712000001",
    scopeSummary: "test",
    ...overrides,
  };
}

// ---------------------------------------------------------------------------
// 1. Channel routing — two agencies, no fallbacks
// ---------------------------------------------------------------------------

const AMBUA = channel({
  id: "ch-ambua",
  agencyId: "ambua-nest-agency",
  phoneNumberId: "1111111111",
  wabaId: "waba-ambua",
});
const HODARI = channel({
  id: "ch-hodari",
  agencyId: "hodari-homes",
  phoneNumberId: "2222222222",
  wabaId: "waba-hodari",
  isSandboxOnly: true,
});

test("channel routing: phone_number_id resolves exactly one agency, never the first row", () => {
  const channels = [AMBUA, HODARI];

  const toAmbua = matchChannelRoute(channels, { phoneNumberId: "1111111111" });
  assert.equal(toAmbua.match?.agencyId, "ambua-nest-agency");
  assert.equal(toAmbua.match?.matchedBy, "phone_number_id");
  assert.equal(toAmbua.match?.isSandboxOnly, false);

  const toHodari = matchChannelRoute(channels, { phoneNumberId: "2222222222" });
  assert.equal(toHodari.match?.agencyId, "hodari-homes");
  assert.equal(toHodari.match?.isSandboxOnly, true, "sandbox flag must travel with the route");
});

test("channel routing: an unknown number is refused, not attributed to anyone", () => {
  const result = matchChannelRoute([AMBUA, HODARI], { phoneNumberId: "9999999999" });
  assert.equal(result.match, null);
  assert.equal(result.reason, "unknown_channel");

  const noIds = matchChannelRoute([AMBUA, HODARI], {});
  assert.equal(noIds.match, null);
  assert.equal(noIds.reason, "missing_number_id");
});

test("channel routing: waba_id is a secondary key and ambiguity is refused", () => {
  const byWaba = matchChannelRoute([AMBUA, HODARI], { wabaId: "waba-hodari" });
  assert.equal(byWaba.match?.agencyId, "hodari-homes");
  assert.equal(byWaba.match?.matchedBy, "waba_id");

  // An unknown phone_number_id must NOT fall back to a WABA belonging elsewhere.
  const mismatch = matchChannelRoute([AMBUA, HODARI], {
    phoneNumberId: "3333333333",
    wabaId: "waba-ambua",
  });
  // The WABA still identifies its own owner — but never the unknown number's.
  assert.equal(mismatch.match?.agencyId, "ambua-nest-agency");
  assert.notEqual(mismatch.match?.phoneNumberId, "3333333333");

  const shared = matchChannelRoute(
    [AMBUA, channel({ id: "ch-2", agencyId: "hodari-homes", wabaId: "waba-ambua" })],
    { wabaId: "waba-ambua" }
  );
  assert.equal(shared.match, null, "two rows sharing a WABA cannot identify one agency");
});

test("channel routing: an inactive or token-less channel stops routing", () => {
  const inactive = matchChannelRoute(
    [channel({ id: "ch-off", agencyId: "agency-a", phoneNumberId: "4444", isActive: false })],
    { phoneNumberId: "4444" }
  );
  assert.equal(inactive.match, null);
  assert.equal(inactive.reason, "inactive_channel");

  const tokenless = matchChannelRoute(
    [channel({ id: "ch-notoken", agencyId: "agency-a", phoneNumberId: "5555", hasToken: false })],
    { phoneNumberId: "5555" }
  );
  assert.equal(tokenless.match, null);
  assert.equal(tokenless.reason, "no_token");
});

// ---------------------------------------------------------------------------
// 2. Token encryption — dedicated key, dedicated version
// ---------------------------------------------------------------------------

const TOKEN_ENV = {
  WHATSAPP_TOKEN_ENC_KEY: "t".repeat(48),
  WHATSAPP_TOKEN_ENC_KEY_VERSION: "3",
};

test("channel tokens round-trip with AES-256-GCM and carry their key version", () => {
  const stored = encryptChannelToken("EAAB-secret-token-value", { env: TOKEN_ENV });
  assert.match(stored, /^v1\.3\./, "envelope records the key version");
  assert.equal(decryptChannelToken(stored, { env: TOKEN_ENV }), "EAAB-secret-token-value");
  assert.equal(decryptChannelTokenResult(stored, { env: TOKEN_ENV })?.keyVersion, 3);
});

test("channel tokens fail closed: missing key, short key, rotated key, reused secret", () => {
  assert.equal(tokenKeyStatus({}).available, false);
  assert.equal(
    tokenKeyStatus({ WHATSAPP_TOKEN_ENC_KEY: "too-short" }).available,
    false
  );

  const stored = encryptChannelToken("token-value-123", { env: TOKEN_ENV });
  // A different key cannot read it (GCM authentication fails — no partial data).
  assert.equal(
    decryptChannelToken(stored, {
      env: { WHATSAPP_TOKEN_ENC_KEY: "d".repeat(48) },
    }),
    ""
  );
  // Rotation is forward-only: a row keeps the version that wrapped it, so an
  // old ciphertext still decrypts after the deployment bumps the version…
  assert.equal(
    decryptChannelToken(stored, {
      env: { ...TOKEN_ENV, WHATSAPP_TOKEN_ENC_KEY_VERSION: "4" },
    }),
    "token-value-123"
  );
  // …and a re-wrap under the new version produces a fresh envelope.
  const rewrapped = encryptChannelToken("token-value-123", {
    env: { ...TOKEN_ENV, WHATSAPP_TOKEN_ENC_KEY_VERSION: "4" },
  });
  assert.match(rewrapped, /^v1\.4\./);

  for (const name of FORBIDDEN_TOKEN_KEY_ENVS) {
    const status = tokenKeyStatus({
      WHATSAPP_TOKEN_ENC_KEY: "same-secret-value-".padEnd(40, "x"),
      [name]: "same-secret-value-".padEnd(40, "x"),
    });
    assert.equal(status.available, false, `${name} must never be reused as the token key`);
  }

  assert.equal(encryptChannelToken("", { env: TOKEN_ENV }), "");
  assert.throws(() => encryptChannelToken("value", { env: {} }), /WHATSAPP_TOKEN_ENC_KEY/);
});

// ---------------------------------------------------------------------------
// 3. OTP step-up — bound, capped and expiring
// ---------------------------------------------------------------------------

test("OTP hash is bound to agency + phone + tenant and keyed by its own secret", () => {
  const env = { WHATSAPP_OTP_HMAC_KEY: "o".repeat(40) };
  const base = {
    challengeId: "challenge-1",
    agencyId: "ambua-nest-agency",
    phoneE164: "+254712000001",
    tenantId: "tenant-a1",
    code: "1234",
  };
  const hash = hashWhatsAppOtpCode(base, env);
  assert.equal(hash.length, 64);
  assert.equal(hashWhatsAppOtpCode(base, env), hash, "deterministic for the same binding");

  assert.notEqual(
    hashWhatsAppOtpCode({ ...base, agencyId: "hodari-homes" }, env),
    hash,
    "another workspace's challenge cannot share a hash"
  );
  assert.notEqual(
    hashWhatsAppOtpCode({ ...base, tenantId: "tenant-a2" }, env),
    hash,
    "another tenant's challenge cannot share a hash"
  );
  assert.notEqual(
    hashWhatsAppOtpCode({ ...base, phoneE164: "+254712000002" }, env),
    hash
  );
  assert.equal(hashWhatsAppOtpCode(base, {}), "", "no key ⇒ no hash, fail closed");

  assert.equal(
    otpChallengeBinding({ agencyId: "a", phoneE164: "+254700000000", tenantId: "t" }),
    "a|+254700000000|t"
  );
  assert.equal(safeEqualHex("abcd", "abcd"), true);
  assert.equal(safeEqualHex("abcd", "abce"), false);
  assert.equal(safeEqualHex("", ""), false);
});

test("OTP key must be dedicated, not the token key or the app secret", () => {
  assert.equal(whatsappOtpKeyStatus({}).available, false);
  assert.equal(
    whatsappOtpKeyStatus({ WHATSAPP_OTP_HMAC_KEY: "short" }).available,
    false
  );
  for (const name of [
    "WHATSAPP_TOKEN_ENC_KEY",
    "META_APP_SECRET",
    "WHATSAPP_APP_SECRET",
    "WHATSAPP_CONFIG_KEY",
    "ASSISTANT_OTP_SECRET",
  ]) {
    const value = "shared".padEnd(40, "z");
    assert.equal(
      whatsappOtpKeyStatus({ WHATSAPP_OTP_HMAC_KEY: value, [name]: value }).available,
      false,
      `${name} must never double as the OTP key`
    );
  }
  assert.equal(
    whatsappOtpKeyStatus({ WHATSAPP_OTP_HMAC_KEY: "o".repeat(40) }).available,
    true
  );
});

test("OTP attempts: wrong digits consume attempts, the last one locks, expiry wins", () => {
  const future = new Date(Date.now() + 60_000);
  const past = new Date(Date.now() - 60_000);

  const firstWrong = evaluateOtpAttempt({
    status: "pending",
    attempts: 0,
    maxAttempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    expiresAt: future,
    codeMatches: false,
  });
  assert.equal(firstWrong.outcome, "invalid");
  assert.equal(firstWrong.attempts, 1);
  assert.equal(firstWrong.status, "pending");
  assert.equal(firstWrong.attemptsLeft, WHATSAPP_OTP_MAX_ATTEMPTS - 1);

  const lastChance = evaluateOtpAttempt({
    status: "pending",
    attempts: WHATSAPP_OTP_MAX_ATTEMPTS - 1,
    maxAttempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    expiresAt: future,
    codeMatches: false,
  });
  assert.equal(lastChance.outcome, "invalid");
  assert.equal(lastChance.status, "locked");
  assert.equal(lastChance.lock, true);
  assert.equal(lastChance.attemptsLeft, 0);

  const locked = evaluateOtpAttempt({
    status: "locked",
    attempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    maxAttempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    expiresAt: future,
    codeMatches: true,
  });
  assert.equal(locked.outcome, "locked", "a burned challenge never revives");

  const expired = evaluateOtpAttempt({
    status: "pending",
    attempts: 0,
    maxAttempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    expiresAt: past,
    codeMatches: true,
  });
  assert.equal(expired.outcome, "expired", "expiry beats a correct code");

  const correct = evaluateOtpAttempt({
    status: "pending",
    attempts: 1,
    maxAttempts: WHATSAPP_OTP_MAX_ATTEMPTS,
    expiresAt: future,
    codeMatches: true,
  });
  assert.equal(correct.outcome, "verified");
  assert.equal(correct.attempts, 1, "a success does not consume an attempt");
});

test("OTP step-up decisions: verified single match proceeds, ambiguity steps up, sandbox denies", () => {
  const base = {
    verified: true,
    role: "tenant",
    tenantId: "tenant-a1",
    matchCount: 1,
    staffMatched: false,
    otpConfigured: true,
    sandboxOnly: false,
  };
  assert.equal(decideOtpStepUp(base).action, "proceed");
  assert.equal(decideOtpStepUp({ ...base, staffMatched: true, matchCount: 0 }).action, "proceed");
  assert.equal(decideOtpStepUp({ ...base, verified: false, matchCount: 0 }).action, "step_up");
  assert.equal(decideOtpStepUp({ ...base, matchCount: 2 }).action, "step_up");
  assert.equal(
    decideOtpStepUp({ ...base, verified: false, matchCount: 0, otpConfigured: false }).action,
    "deny",
    "without an OTP key an unverified sender is refused, not fed guesses"
  );
  assert.equal(decideOtpStepUp({ ...base, sandboxOnly: true }).action, "deny");
  assert.equal(
    decideOtpStepUp({ ...base, sandboxOnly: true }).reason,
    "sandbox_only",
    "a sandbox channel never issues a live code"
  );

  // Every message is polite, English and never mentions another brand.
  for (const decision of [
    decideOtpStepUp({ ...base, verified: false, matchCount: 0 }),
    decideOtpStepUp({ ...base, matchCount: 2 }),
    decideOtpStepUp({ ...base, sandboxOnly: true }),
    decideOtpStepUp({ ...base, verified: false, matchCount: 0, otpConfigured: false }),
  ]) {
    assert.ok(decision.message.length > 10);
    assert.equal(/ambua|hodari|swahili|habari/i.test(decision.message), false);
  }

  assert.equal(normalizePhoneE164("0712345678"), "+254712345678");
  assert.equal(normalizePhoneE164("+254 712 345 678"), "+254712345678");
  assert.equal(normalizePhoneE164("254712345678"), "+254712345678");
  assert.equal(normalizePhoneE164("0712"), "");
  assert.equal(looksLikeOtpCode(" 1234 "), true);
  assert.equal(looksLikeOtpCode("12345"), false);
  assert.equal(looksLikeOtpCode("rent 3000"), false);
});

// ---------------------------------------------------------------------------
// 4. Sandbox gating
// ---------------------------------------------------------------------------

test("sandbox channels block live financial sends but still allow chat", () => {
  for (const kind of LIVE_SEND_KINDS) {
    assert.equal(
      sandboxBlocksLiveSend({ isSandboxOnly: true, kind }),
      true,
      `${kind} must be blocked on a sandbox channel`
    );
  }
  assert.equal(sandboxBlocksLiveSend({ isSandboxOnly: true, kind: "chat" }), false);
  assert.equal(sandboxBlocksLiveSend({ isSandboxOnly: true, kind: "reminder" }), false);
  assert.equal(
    sandboxBlocksLiveSend({ isSandboxOnly: false, kind: "invoice" }),
    false,
    "a live channel is unaffected"
  );

  assert.equal(asksForAccountData("What is my balance please?"), true);
  assert.equal(asksForAccountData("Send me my invoice"), true);
  assert.equal(asksForAccountData("Hello, do you have bedsitters in Langas?"), false);

  const notice = sandboxChannelNotice();
  assert.match(notice, /testing only/i);
  assert.equal(/9597373|247247|407352|0722712935/.test(notice), false);
});

// ---------------------------------------------------------------------------
// 5. Tool RBAC — tenants read only their own ledger, scouts read nothing
// ---------------------------------------------------------------------------

const declarationNames = (role: AssistantIdentity) =>
  buildToolDeclarations(role).map((declaration) => declaration.name);

test("unverified callers are offered no financial tool at all", () => {
  assert.deepEqual(declarationNames(identity({ verified: false, role: "guest", tenantId: "" })), []);
});

test("tenants get the scoped self-service reads and nothing administrative", () => {
  const names = declarationNames(identity({ role: "tenant", tenantId: "tenant-a1" }));
  assert.ok(names.includes("get_my_invoice"));
  assert.ok(names.includes("get_my_balance"));
  assert.equal(names.includes("lookup_landlord_report"), false);
  assert.equal(names.includes("lookup_agent_portfolio_report"), false);
  assert.equal(names.includes("send_agent_report_whatsapp"), false);
});

test("scouts hold no financial tools, and field agents hold no portfolio tools", () => {
  const scout = declarationNames(
    identity({ role: "scout", tenantId: "", staffRole: "field_agent" })
  );
  assert.deepEqual(scout, [], "a scout never reads an invoice, balance, commission or payout");

  const fieldAgent = declarationNames(
    identity({ role: "admin", tenantId: "", staffUserId: "u1", staffRole: "field_agent" })
  );
  assert.equal(fieldAgent.includes("lookup_agent_portfolio_report"), false);
  assert.equal(fieldAgent.includes("send_agent_report_whatsapp"), false);
  assert.equal(fieldAgent.includes("get_my_invoice"), false);

  const owner = declarationNames(
    identity({ role: "admin", tenantId: "", staffUserId: "u2", staffRole: "agency_owner" })
  );
  assert.ok(owner.includes("lookup_agent_portfolio_report"));
  assert.equal(owner.includes("get_my_invoice"), false, "staff use the phone-scoped lookup");
});

test("landlords cannot use the tenant self-service tools", () => {
  const names = declarationNames(
    identity({ role: "landlord", tenantId: "", landlordName: "Benedict", staffRole: "" })
  );
  assert.equal(names.includes("get_my_invoice"), false);
  assert.equal(names.includes("get_my_balance"), false);
  assert.ok(names.includes("lookup_landlord_report"));
});

test("the self-service tools are declared with no arguments at all", () => {
  for (const name of ["get_my_invoice", "get_my_balance"] as const) {
    assert.ok(TOOL_NAMES.includes(name));
    const declaration = buildToolDeclarations(identity({ role: "tenant" })).find(
      (row) => row.name === name
    );
    assert.ok(declaration, `${name} is offered to a tenant`);
    const schema = declaration.parametersJsonSchema as { properties?: Record<string, unknown> };
    assert.deepEqual(schema.properties ?? {}, {}, `${name} exposes no arguments`);
  }
});

test("tenant reads refuse a payload from another workspace or another tenant", () => {
  const ok = tenantScopeMatches({
    identityAgencyId: "agency-a",
    payloadAgencyId: "agency-a",
    identityTenantId: "tenant-a1",
    tenantId: "tenant-a1",
  });
  assert.equal(ok, true);

  assert.equal(
    tenantScopeMatches({
      identityAgencyId: "agency-a",
      payloadAgencyId: "hodari-homes",
      identityTenantId: "tenant-a1",
      tenantId: "tenant-a1",
    }),
    false,
    "a payload from another workspace never renders"
  );
  assert.equal(
    tenantScopeMatches({
      identityAgencyId: "agency-a",
      payloadAgencyId: "agency-a",
      identityTenantId: "tenant-a1",
      tenantId: "tenant-a2",
    }),
    false,
    "another tenant's id inside the same agency never renders"
  );
  assert.equal(
    tenantScopeMatches({
      identityAgencyId: "",
      payloadAgencyId: "",
      identityTenantId: "",
      tenantId: "",
    }),
    false,
    "blank scope is refused, not treated as a match"
  );
});

// ---------------------------------------------------------------------------
// 6. Two-agency branding isolation (Ambua Nest Realty vs Hodari Homes)
// ---------------------------------------------------------------------------

const AMBUA_BRANDING = buildAssistantBranding({
  id: "ambua-nest-agency",
  name: "Ambua Nest Realty",
  displayName: "Ambua Nest Realty",
  isPrimary: true,
  isPlatformOwner: true,
  phone: "0722712935",
});

const HODARI_BRANDING = buildAssistantBranding({
  id: "hodari-homes",
  name: "Hodari Homes",
  displayName: "Hodari Homes",
  phone: "0712000111",
  tillNumber: "4455661",
  paybillNumber: "600100",
  penaltyAccountName: "HODARI",
});

test("Hodari Homes' desk quotes only its own record — no Ambua brand, till, paybill or rate card", () => {
  assert.equal(HODARI_BRANDING.isPlatform, false);
  assert.equal(HODARI_BRANDING.agencyName, "Hodari Homes");
  assert.equal(HODARI_BRANDING.till, "4455661");
  assert.equal(HODARI_BRANDING.paybill, "600100");

  const prompt = buildSystemInstruction({
    branding: HODARI_BRANDING,
    identity: { verified: true, role: "admin", actorName: "Hodari Owner", scopeSummary: "own workspace" },
    pathname: "/dashboard",
    liveUnits: "",
  });

  for (const leak of [
    "Ambua",
    "9597373",
    "247247",
    "407352",
    "0722712935",
    "Beavon",
    // Split so this guard file itself never trips the trading-name scanner.
    ["Eldoret", "House", "Finder"].join(" "),
    "@ambuanestrealty",
  ]) {
    assert.equal(prompt.includes(leak), false, `Hodari prompt leaks ${leak}`);
  }
  assert.equal(/PROPERTY VIEWING FEES/i.test(prompt), false, "no Ambua viewing tiers leak");
  assert.equal(/5%–6%/.test(prompt), false, "no Ambua commission band leaks");
  assert.equal(/1,500|2,500|7,500/.test(prompt), false, "no Ambua fee figures leak");
  assert.match(prompt, /Hodari Homes/);
});

test("Ambua Nest Realty keeps its own rate card, commitment/balance rules and 5%–6% commission", () => {
  const prompt = buildSystemInstruction({
    branding: AMBUA_BRANDING,
    identity: { verified: false, role: "guest", actorName: "Visitor", scopeSummary: "public" },
    pathname: "/",
    liveUnits: "",
  });
  assert.match(prompt, /PROPERTY VIEWING FEES/);
  assert.match(prompt, /Commitment Fee/);
  assert.match(prompt, /5%–6%/);
  assert.match(prompt, /No-show/);
  assert.match(prompt, /9597373/);
  assert.match(prompt, /407352/);
});

// ---------------------------------------------------------------------------
// 7. Wiring guards — no cross-agency fallbacks, ever
// ---------------------------------------------------------------------------

const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

test("the webhook resolves the agency from the channel table and fails closed", () => {
  const handler = read("src/lib/whatsapp-webhook-handler.ts");
  assert.match(handler, /resolveInboundChannel/);
  assert.match(handler, /agency_whatsapp_channels|resolveInboundChannel/);
  assert.match(handler, /unknown_number|unknown_channel/);
  assert.match(handler, /decideOtpStepUp/);
  assert.match(handler, /verifyWhatsAppOtpChallenge/);
  assert.match(handler, /issueWhatsAppOtpChallenge/);
  assert.match(handler, /sandboxOnly/);
});

test("webhook signatures fail closed in production when no secret is configured", () => {
  const handler = read("src/lib/whatsapp-webhook-handler.ts");
  assert.match(handler, /process\.env\.NODE_ENV === "production"/);
  assert.match(handler, /return !production/);
  assert.match(handler, /verifySignatureWithSecret/);
});

test("the legacy AI engine has no first-agency fallback left", () => {
  const ai = read("src/lib/whatsapp-ai.ts");
  assert.equal(/allAgencies\[0\]/.test(ai), false, "no 'first agency' fallback");
  assert.equal(/ambua-nest-agency"/.test(ai), false, "no hardcoded fallback agency id");
  assert.match(ai, /No workspace channel resolved for this number/);
  assert.match(ai, /whatsappBsuid/);
});

test("migration 0037 and the bootstrap mirror create the channel + OTP tables", () => {
  const migration = read("drizzle/0037_agency_whatsapp_channels.sql");
  for (const fragment of [
    "CREATE TABLE IF NOT EXISTS agency_whatsapp_channels",
    "phone_number_id text NOT NULL",
    "waba_id text NOT NULL DEFAULT ''",
    "display_phone text NOT NULL DEFAULT ''",
    "encrypted_access_token text NOT NULL DEFAULT ''",
    "key_version integer NOT NULL DEFAULT 1",
    "is_active boolean NOT NULL DEFAULT true",
    "is_sandbox_only boolean NOT NULL DEFAULT false",
    "CREATE UNIQUE INDEX IF NOT EXISTS uq_agency_wa_channels_phone_number_id",
    "CREATE TABLE IF NOT EXISTS whatsapp_otp_challenges",
    "phone_e164 text NOT NULL",
    "tenant_id text NOT NULL DEFAULT ''",
    "attempts integer NOT NULL DEFAULT 0",
    "max_attempts integer NOT NULL DEFAULT 5",
    "expires_at timestamp with time zone NOT NULL",
    "whatsapp_bsuid",
  ]) {
    assert.ok(migration.includes(fragment), `migration missing: ${fragment}`);
  }

  const bootstrap = read("src/db/bootstrap.ts");
  assert.match(bootstrap, /agency_whatsapp_channels/);
  assert.match(bootstrap, /whatsapp_otp_challenges/);
  assert.match(bootstrap, /uv_agency|uq_agency_wa_channels_phone_number_id/);
  assert.match(bootstrap, /ADD COLUMN IF NOT EXISTS whatsapp_bsuid/);
});

test("tokens, signatures and OTPs use three different secrets", () => {
  const crypto = read("src/lib/whatsapp-token-crypto.ts");
  assert.match(crypto, /WHATSAPP_TOKEN_ENC_KEY/);
  assert.equal(/META_APP_SECRET\?\?/.test(crypto), false, "never derives from the app secret");
  assert.match(crypto, /FORBIDDEN_TOKEN_KEY_ENVS/);

  const otp = read("src/lib/whatsapp-otp.ts");
  assert.match(otp, /WHATSAPP_OTP_HMAC_KEY/);
  assert.match(otp, /FORBIDDEN_OTP_KEY_ENVS/);

  const send = read("src/lib/whatsapp-send.ts");
  assert.match(send, /sandboxBlocksLiveSend/);
  assert.match(send, /SANDBOX_SEND_BLOCKED/);
});

test("the admin channel API is agency-scoped and write-guarded", () => {
  const route = read("src/app/api/admin/whatsapp-channels/route.ts");
  assert.match(route, /resolveActorContext/);
  assert.match(route, /requireRoles\(actor, \["admin"\]/);
  assert.match(route, /manage_whatsapp/);
  assert.match(route, /view_whatsapp/);
  assert.match(route, /actor\.agencyId/);
  assert.equal(/body\.agencyId/.test(route), false, "the agency id never comes from the body");
  assert.match(route, /rotateAgencyChannelToken/);
  assert.match(route, /setAgencyChannelSandbox/);
});

// ---------------------------------------------------------------------------
// 8. Access-token normalisation and "Sync from WABA" wiring
// ---------------------------------------------------------------------------

import {
  accessTokenFingerprint,
  auditAccessToken,
  normalizeAccessToken,
  normalizeGraphApiVersion,
} from "../src/lib/whatsapp-access-token";

test("access tokens: a pasted Bearer prefix, quotes or whitespace never reach Meta doubled", () => {
  const raw = "EAAB" + "x".repeat(40);
  for (const pasted of [
    raw,
    `Bearer ${raw}`,
    `bearer ${raw}`,
    `"Bearer ${raw}"`,
    `Bearer "${raw}"`,
    `  ${raw}\r\n`,
    `\u00a0${raw}\u200b`,
    `'${raw}'`,
    `Bearer   Bearer ${raw}`,
  ]) {
    assert.equal(normalizeAccessToken(pasted), raw, `failed to normalise: ${JSON.stringify(pasted)}`);
  }
  assert.equal(normalizeAccessToken(""), "");
  assert.equal(normalizeAccessToken(null), "");
  assert.equal(normalizeAccessToken(normalizeAccessToken(`Bearer ${raw}`)), raw, "idempotent");
  assert.equal(accessTokenFingerprint(`Bearer ${raw}`), accessTokenFingerprint(raw));
  assert.equal(accessTokenFingerprint(raw).includes(raw), false, "fingerprint never contains the token");
});

test("graph API version: only a clean vNN.N reaches the URL", () => {
  assert.equal(normalizeGraphApiVersion("v21.0", "v22.0"), "v21.0");
  assert.equal(normalizeGraphApiVersion(" 21.0 ", "v22.0"), "v21.0");
  assert.equal(normalizeGraphApiVersion("https://graph.facebook.com/v21.0/", "v22.0"), "v21.0");
  assert.equal(normalizeGraphApiVersion("", "v22.0"), "v22.0");
  assert.equal(normalizeGraphApiVersion("v21.0/../../x", "v22.0"), "v22.0");
});

test("sync: WABA comes from the same source as the token, never a stale legacy row", () => {
  const connection = read("src/lib/whatsapp-connection.ts");
  // Channel-first: the channel's wabaId is read and the legacy WABA only pairs with the legacy token.
  assert.match(connection, /wabaId: \(channel\.channel\.wabaId \?\? ""\)\.trim\(\)/);
  assert.match(connection, /wabaId: \(connection\.wabaId \|\| ""\)\.trim\(\)/);

  const templates = read("src/lib/whatsapp-templates.ts");
  assert.equal(/loadConnection/.test(templates), false, "sync must not read the legacy WABA directly");
  assert.match(templates, /config\.wabaId/);
  assert.match(templates, /normalizeAccessToken\(config\.accessToken\)/);
  assert.match(templates, /describeGraphFailure/);
  assert.match(templates, /httpStatus: described\.httpStatus/);

  // A failed sync is read-only: no connection write, no lastError, no status flag.
  const syncBody = templates.slice(
    templates.indexOf("export async function syncTemplates"),
    templates.indexOf("/** True when this agency has at least one approved template")
  );
  const failureBlock = syncBody.slice(0, syncBody.indexOf("const templates = Array.isArray"));
  assert.equal(/\bdb\b|whatsappConnections/.test(failureBlock), false, "no DB access before a successful fetch");
});

test("sync: a #100 nonexisting message_templates field is non-blocking and preserves manual names", () => {
  const templates = read("src/lib/whatsapp-templates.ts");
  assert.match(templates, /templates_unavailable_for_account_id/);
  assert.match(templates, /syncedCount: 0/);
  assert.match(
    templates,
    /Meta did not expose message_templates on the stored account ID; verify template names manually in WhatsApp Manager\./
  );
  assert.match(templates, /nonexisting field/);
  assert.match(templates, /message_templates/);
  assert.match(templates, /scout_login_otp/);
  assert.match(templates, /viewing_booking_alert/);
  // The exact Meta payload is logged server-side; only the fingerprint is token-derived.
  assert.match(templates, /graphPayload: payload/);
  assert.match(templates, /preserveManualTemplates\(input\.agencyId\)/);

  // The fallback branch must never reference the raw access token.
  const syncBody = templates.slice(
    templates.indexOf("export async function syncTemplates"),
    templates.indexOf("/** True when this agency has at least one approved template")
  );
  const fallbackBranch = syncBody.slice(syncBody.indexOf("isMessageTemplatesFieldMissing(payload)"));
  assert.equal(/accessToken\b/.test(fallbackBranch), false, "fallback must not reference the raw token");

  // The route returns HTTP 200 for the non-blocking outcome, 400 for a real error.
  const route = read("src/app/api/whatsapp/settings/route.ts");
  assert.match(route, /result\.ok \|\| result\.nonBlocking \? 200 : 400/);

  // The settings card shows a warning, not the rose error banner.
  const settings = read("src/components/WhatsAppSettingsSection.tsx");
  assert.match(settings, /templates_unavailable_for_account_id/);
  assert.match(settings, /data\.warning/);
  assert.match(settings, /setWarning/);
});

test("save paths store the normalised token and version", () => {
  const connection = read("src/lib/whatsapp-connection.ts");
  assert.match(connection, /normalizeAccessToken\(input\.accessToken\)/);
  const channels = read("src/lib/whatsapp-channels.ts");
  assert.match(channels, /encryptChannelToken\(token\)/);
  // Rotation goes through the same normaliser as attach.
  assert.match(channels, /normalizeAccessToken\(input\.accessToken\)/);
});

test("settings token rotation updates the active channel, not just the legacy row", () => {
  const route = read("src/app/api/whatsapp/settings/route.ts");
  const save = route.slice(route.indexOf("const data = parsed.data;"));
  assert.match(save, /activeChannels\.find\(\(channel\) => channel\.phoneNumberId === phoneNumberId\)/);
  assert.match(save, /if \(data\.accessToken\?\.trim\(\) && activeChannels\.length && !activeChannel\)/);
  assert.match(save, /activeChannel && !tokenKeyStatus\(\)\.available/);
  assert.match(save, /saveAgencyChannel\(\{[\s\S]*?agencyId: actor\.agencyId,[\s\S]*?phoneNumberId,[\s\S]*?accessToken: data\.accessToken/);
  assert.match(save, /accessToken: activeChannel \? null : data\.accessToken/);
  const connection = read("src/lib/whatsapp-connection.ts");
  assert.match(connection, /listAgencyChannels\(agencyId\)\)\.some\(\(row\) => row\.isActive\)/);
  assert.match(connection, /hasAccessToken: activeChannel \? Boolean\(activeChannel\.encryptedAccessToken\)/);
  assert.match(route, /setAgencyChannelActive\(\{ agencyId: actor\.agencyId, channelId: channel\.id, isActive: false \}\)/);
});

test("deployment limits and WhatsApp defaults stay aligned", () => {
  assert.match(read("next.config.ts"), /productionBrowserSourceMaps: false/);
  assert.match(read("next.config.ts"), /preloadEntriesOnStart: false/);
  assert.match(read("package.json"), /--max-old-space-size=384/);
  assert.match(read("src/components/WhatsAppSettingsSection.tsx"), /apiVersion: "v21\.0"/);
  for (const file of ["src/lib/whatsapp-automation.ts", "src/db/schema.ts", "src/db/bootstrap.ts"]) {
    const defaults = read(file);
    assert.match(defaults, /Thank you for contacting Ambua Nest Realty\. Our office is closed/);
    assert.match(defaults, /Thank you for contacting Ambua Nest Realty\. A member of our team/);
    assert.doesNotMatch(defaults.slice(defaults.indexOf("after_hours_text"), defaults.indexOf("opt_out_enabled")), /Eldoret House Finder/);
  }
});

// ---------------------------------------------------------------------------
// 9. Token-source audit — no double encryption, no silent legacy fallback
// ---------------------------------------------------------------------------

const AUDIT_ENV = {
  WHATSAPP_TOKEN_ENC_KEY: "a".repeat(48),
  WHATSAPP_TOKEN_ENC_KEY_VERSION: "2",
};

test("token audit names double encryption, JWTs, truncation and junk without leaking the value", () => {
  const token = "EAA" + "b".repeat(80);
  assert.equal(auditAccessToken(token, "sync").shape, "meta");
  assert.equal(auditAccessToken(token, "sync").warning, "");

  // Double-encrypted: the decrypted plaintext is itself one of our envelopes.
  const once = encryptChannelToken(token, { env: AUDIT_ENV });
  const twice = encryptChannelToken(once, { env: AUDIT_ENV });
  const decrypted = decryptChannelToken(twice, { env: AUDIT_ENV });
  assert.equal(decrypted, once);
  const audit = auditAccessToken(decrypted, "sync");
  assert.equal(audit.shape, "channel_envelope");
  assert.match(audit.warning, /double-encrypted/);
  assert.equal(audit.fingerprint.includes(once), false, "audit never returns the value");

  // The legacy module's 4-part envelope is a different, diagnosable shape.
  const legacy = `v1.${"c".repeat(24)}.${"d".repeat(24)}.${"e".repeat(24)}`;
  assert.equal(auditAccessToken(legacy, "sync").shape, "legacy_envelope");

  // JWT / truncated / junk / empty.
  const jwt = `${"a".repeat(20)}.${"b".repeat(20)}.${"c".repeat(20)}`;
  assert.equal(auditAccessToken(jwt, "sync").shape, "jwt");
  assert.equal(auditAccessToken("EAAshort", "sync").shape, "short");
  assert.equal(auditAccessToken(`EAA${"x".repeat(40)}!!!`, "sync").shape, "unparseable");
  assert.equal(auditAccessToken("", "sync").shape, "empty");
});

test("channel token diagnosis separates a legacy envelope from a key mismatch", () => {
  const stored = encryptChannelToken(`EAA${"f".repeat(60)}`, { env: AUDIT_ENV });
  assert.equal(diagnoseChannelToken(stored, { env: AUDIT_ENV }).readable, true);
  assert.equal(diagnoseChannelToken(stored, { env: AUDIT_ENV }).issue, "");

  // Right envelope, wrong key material → auth_failed (not "malformed").
  const wrongKey = diagnoseChannelToken(stored, {
    env: { ...AUDIT_ENV, WHATSAPP_TOKEN_ENC_KEY: "b".repeat(48) },
  });
  assert.equal(wrongKey.readable, false);
  assert.equal(wrongKey.issue, "auth_failed");

  // 4-part envelope → the row was written by the legacy module.
  const legacy = `v1.${"c".repeat(24)}.${"d".repeat(24)}.${"e".repeat(24)}`;
  assert.equal(diagnoseChannelToken(legacy, { env: AUDIT_ENV }).issue, "legacy_envelope");

  assert.equal(diagnoseChannelToken(stored, { env: {} }).issue, "key_unavailable");
  assert.equal(diagnoseChannelToken("", { env: AUDIT_ENV }).issue, "empty");
});

test("sync logs the token source, WABA id and fingerprint; the resolver names channel vs legacy", () => {
  const templates = read("src/lib/whatsapp-templates.ts");
  assert.match(templates, /tokenSource/);
  assert.match(templates, /tokenFingerprint: tokenId/);
  assert.match(templates, /wabaId,/);
  assert.match(templates, /auditAccessToken/);
  assert.match(templates, /tokenSource,\n\s*tokenWarning,/);

  const connection = read("src/lib/whatsapp-connection.ts");
  assert.match(connection, /tokenSource: "channel"/);
  assert.match(connection, /tokenSource: "legacy"/);
  assert.match(connection, /tokenSource: "platform"/);
  // An unreadable channel token is reported, never silently skipped.
  assert.match(connection, /unreadable/);
});

test("every Graph send path normalises the token before it reaches Meta", () => {
  const receipt = read("src/lib/whatsapp-receipt.ts");
  assert.match(receipt, /resolveWhatsAppConfig\(agencyId\)/);
  assert.match(receipt, /payment\.agencyId/);
  assert.equal(
    /getWhatsAppCloudConfig\(/.test(receipt),
    false,
    "receipts must resolve the payment agency's credentials, not raw env config"
  );
  assert.equal(
    /process\.env\.WHATSAPP_CLOUD_ACCESS_TOKEN\?\.trim\(\)/.test(receipt),
    false,
    "the receipt path must not read a platform token directly"
  );

  const alerts = read("src/lib/marketplace/house-alert-delivery.ts");
  assert.match(alerts, /normalizeAccessToken/);
  assert.match(alerts, /normalizeGraphApiVersion/);

  const reply = read("src/lib/marketplace/whatsapp-reply.ts");
  assert.match(reply, /getWhatsAppCloudConfig/);
  assert.match(reply, /platform-owned marketplace auto-matcher/);

  const scout = read("src/lib/marketplace/scout-auth.ts");
  assert.match(scout, /sendWhatsAppText\(/);
  assert.match(scout, /agencyId: agent\.agencyId/);
  assert.equal(
    /cloudApiSender/.test(scout),
    false,
    "Scout OTP must never fall back to the platform marketplace sender"
  );
});

test("queue retries are atomic and send telemetry stays log-safe", () => {
  const queue = read("src/lib/whatsapp-queue.ts");
  assert.match(queue, /export async function processWhatsAppQueue/);
  assert.match(queue, /claimQueuedOutbound/);
  assert.match(queue, /WHATSAPP_QUEUE_MAX_ATTEMPTS/);
  assert.match(queue, /queueId: row\.id/);
  assert.match(read("src/app/api/whatsapp/queue/route.ts"), /processWhatsAppQueue/);

  const send = read("src/lib/whatsapp-send.ts");
  assert.match(send, /logWhatsAppSendSuccess\("text", config\)/);
  assert.match(send, /logWhatsAppSendSuccess\("template", config\)/);
  for (const field of ["tokenSource", "phoneNumberId", "fingerprint", "length", "shape"]) {
    assert.match(send, new RegExp(`${field}:`));
  }
  assert.equal(
    /console\.info\([^;]*config\.accessToken/.test(send),
    false,
    "success telemetry must never log the access token or its config object"
  );
});

test("the write-only credential forms omit an empty secret instead of clearing it", () => {
  const settings = read("src/components/WhatsAppSettingsSection.tsx");
  assert.match(settings, /accessToken: form\.accessToken \|\| undefined/);
  const channels = read("src/components/WhatsAppChannelsSection.tsx");
  assert.match(channels, /accessToken: form\.accessToken \|\| undefined/);
  assert.match(read("src/app/api/whatsapp/settings/route.ts"), /nullable\(\)/);
  assert.match(read("src/app/api/admin/whatsapp-channels/route.ts"), /nullable\(\)/);
});
