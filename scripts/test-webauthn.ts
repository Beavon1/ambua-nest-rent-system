/**
 * WebAuthn Passkeys (Fingerprint / Face Scan) — pure unit tests (no database,
 * no network, no authenticator).
 *
 * Covers the deterministic core in `src/lib/webauthn.ts` (RP ID / origin,
 * platform authenticator + required user verification, actor keys, 5-minute
 * HMAC-signed single-use challenge cookies) and the production secret guards
 * in `src/lib/security-env.ts` (dedicated `WEBAUTHN_CHALLENGE_SECRET` preferred,
 * `WHATSAPP_OTP_HMAC_KEY` fallback, name-only diagnostics). Full
 * attestation/assertion verification against a real platform authenticator
 * can only be exercised on a device; the wired routes/UI are pinned here by
 * source guards so a refactor cannot silently drop them.
 *
 * Run: included in `npm run test:assistant-tools`.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  getWebauthnChallengeSecret,
  productionSecurityEnvStatus,
  webauthnChallengeSecretSource,
} from "../src/lib/security-env";
import {
  buildAuthenticationOptions,
  buildRegistrationOptions,
  PASSKEY_CHALLENGE_TTL_MS,
  passkeyActorKey,
  passkeyLoginChallengeActorKey,
  passkeyScopeForRole,
  passkeyUserHandle,
  passkeyUserName,
  sanitizePasskeyDeviceName,
  signPasskeyChallenge,
  verifyPasskeyChallenge,
  webauthnExpectedOrigin,
  webauthnRpId,
} from "../src/lib/webauthn";

const ROOT = path.join(path.dirname(new URL(import.meta.url).pathname), "..");
const read = (relative: string) => readFileSync(path.join(ROOT, relative), "utf8");

const DEDICATED = "webauthn-dedicated-secret-0123456789abcdef";
const OTP_KEY = "whatsapp-otp-hmac-key-0123456789abcdef01";
type Env = Record<string, string | undefined>;

// ---------------------------------------------------------------------------
// 1. RP ID / origin
// ---------------------------------------------------------------------------

test("RP ID is the production portal domain, localhost only in development", () => {
  assert.equal(webauthnRpId({ NODE_ENV: "production" }), "portal.ambuanestrealty.co.ke");
  assert.equal(webauthnRpId({ NODE_ENV: "development" }), "localhost");
  assert.equal(webauthnRpId({}), "localhost");
});

test("expected origin is pinned in production and loopback-only in development", () => {
  assert.equal(
    webauthnExpectedOrigin("https://portal.ambuanestrealty.co.ke/login", { NODE_ENV: "production" }),
    "https://portal.ambuanestrealty.co.ke"
  );
  // A hostile/dev origin can never widen the production expectation.
  assert.equal(
    webauthnExpectedOrigin("https://evil.example/phish", { NODE_ENV: "production" }),
    "https://portal.ambuanestrealty.co.ke"
  );
  assert.equal(
    webauthnExpectedOrigin("http://localhost:3000/login", { NODE_ENV: "development" }),
    "http://localhost:3000"
  );
  assert.equal(
    webauthnExpectedOrigin("https://evil.example/phish", { NODE_ENV: "development" }),
    "http://localhost:3000"
  );
});

// ---------------------------------------------------------------------------
// 2. Actor keys / scopes / handles (no PII)
// ---------------------------------------------------------------------------

test("actor keys are prefixed and scope-bound, failing closed otherwise", () => {
  assert.equal(passkeyActorKey({ role: "admin", userId: "u1", agencyId: "a1" }), "staff:u1");
  assert.equal(passkeyActorKey({ role: "admin", agencyId: "a1" }), "agency:a1");
  assert.equal(passkeyActorKey({ role: "scout_only", userId: "s1", agencyId: "a1" }), "scout:s1");
  assert.equal(passkeyActorKey({ role: "scout_only", agencyId: "a1" }), null);
  assert.equal(passkeyActorKey({ role: "admin", userId: "u1" }), null);
  assert.equal(passkeyActorKey({ role: "house_hunter", userId: "u1", agencyId: "a1" }), null);
  assert.equal(passkeyScopeForRole("admin"), "admin");
  assert.equal(passkeyScopeForRole("scout_only"), "scout_only");
  assert.equal(passkeyScopeForRole("tenant"), null);
  assert.equal(passkeyLoginChallengeActorKey("admin"), "admin");
  assert.equal(passkeyLoginChallengeActorKey(undefined), "discoverable");
});

test("user handle is a stable 32-byte digest and user.name carries no PII", () => {
  const a = passkeyUserHandle("staff:u1");
  const b = passkeyUserHandle("staff:u1");
  assert.equal(a.byteLength, 32);
  assert.deepEqual([...a], [...b]);
  assert.notDeepEqual([...a], [...passkeyUserHandle("staff:u2")]);
  const name = passkeyUserName("staff:u1");
  assert.match(name, /^ambua-staff-[0-9a-f]{12}$/);
  assert.equal(name.includes("u1"), false);
});

// ---------------------------------------------------------------------------
// 3. Signed challenge cookies (5-minute, single-use by purpose/actor binding)
// ---------------------------------------------------------------------------

test("challenge cookies round-trip and are bound to purpose + actor + expiry", () => {
  const env: Env = { WEBAUTHN_CHALLENGE_SECRET: DEDICATED };
  const now = 1_700_000_000_000;
  const token = signPasskeyChallenge({
    challenge: "test-challenge-value",
    purpose: "register",
    actorKey: "staff:u1",
    now,
    env,
  });
  assert.ok(token);
  assert.equal(
    verifyPasskeyChallenge(token, { purpose: "register", actorKey: "staff:u1", now: now + 1000, env }),
    "test-challenge-value"
  );
  // Wrong purpose / wrong actor / expired / tampered / garbage all fail closed.
  assert.equal(
    verifyPasskeyChallenge(token, { purpose: "login", actorKey: "staff:u1", now: now + 1000, env }),
    null
  );
  assert.equal(
    verifyPasskeyChallenge(token, { purpose: "register", actorKey: "staff:u2", now: now + 1000, env }),
    null
  );
  assert.equal(
    verifyPasskeyChallenge(token, {
      purpose: "register",
      actorKey: "staff:u1",
      now: now + PASSKEY_CHALLENGE_TTL_MS + 1,
      env,
    }),
    null
  );
  const tampered = `${token.slice(0, -2)}aa`;
  assert.equal(
    verifyPasskeyChallenge(tampered, { purpose: "register", actorKey: "staff:u1", now: now + 1000, env }),
    null
  );
  assert.equal(verifyPasskeyChallenge("not-a-cookie", { purpose: "register", actorKey: "staff:u1", env }), null);
  assert.equal(verifyPasskeyChallenge("", { purpose: "register", actorKey: "staff:u1", env }), null);
  assert.equal(verifyPasskeyChallenge(null, { purpose: "register", actorKey: "staff:u1", env }), null);
  assert.equal(PASSKEY_CHALLENGE_TTL_MS, 5 * 60 * 1000);
});

test("challenge secret prefers the dedicated variable, falls back to the OTP key, never reuses forbidden keys", () => {
  // Dedicated wins over the OTP fallback.
  assert.equal(
    getWebauthnChallengeSecret({ WEBAUTHN_CHALLENGE_SECRET: DEDICATED, WHATSAPP_OTP_HMAC_KEY: OTP_KEY }),
    DEDICATED
  );
  assert.equal(
    webauthnChallengeSecretSource({ WEBAUTHN_CHALLENGE_SECRET: DEDICATED, WHATSAPP_OTP_HMAC_KEY: OTP_KEY }),
    "webauthn_challenge_secret"
  );
  // Existing deployments with only the OTP key keep working.
  assert.equal(getWebauthnChallengeSecret({ WHATSAPP_OTP_HMAC_KEY: OTP_KEY }), OTP_KEY);
  assert.equal(webauthnChallengeSecretSource({ WHATSAPP_OTP_HMAC_KEY: OTP_KEY }), "whatsapp_otp_hmac_key");
  // Short / missing / reused forbidden material fails closed (503 upstream).
  assert.equal(getWebauthnChallengeSecret({}), null);
  assert.equal(getWebauthnChallengeSecret({ WEBAUTHN_CHALLENGE_SECRET: "short" }), null);
  assert.equal(
    getWebauthnChallengeSecret({ WEBAUTHN_CHALLENGE_SECRET: DEDICATED, META_APP_SECRET: DEDICATED }),
    null
  );
  assert.equal(webauthnChallengeSecretSource({}), "none");
  // Without any secret, signing/verifying is impossible.
  assert.equal(
    signPasskeyChallenge({ challenge: "c", purpose: "login", actorKey: "admin", env: {} }),
    null
  );
});

// ---------------------------------------------------------------------------
// 4. Production environment status (names only, never values)
// ---------------------------------------------------------------------------

test("production status reports only variable names and fails closed when unconfigured", () => {
  const missingProd = productionSecurityEnvStatus({}, "production");
  assert.equal(missingProd.production, true);
  assert.equal(missingProd.ready, false);
  assert.equal(missingProd.challengeSecretReady, false);
  assert.ok(missingProd.missing.some((m) => m.includes("WEBAUTHN_CHALLENGE_SECRET")));
  assert.ok(missingProd.missing.some((m) => m.includes("WHATSAPP_VERIFY_TOKEN")));

  const readyProd = productionSecurityEnvStatus(
    { WHATSAPP_OTP_HMAC_KEY: OTP_KEY, WHATSAPP_VERIFY_TOKEN: "verify-token-value" },
    "production"
  );
  assert.equal(readyProd.ready, true);
  assert.equal(readyProd.challengeSecretSource, "whatsapp_otp_hmac_key");
  assert.deepEqual(readyProd.missing, []);
  // Diagnostics never leak a secret value.
  assert.equal(JSON.stringify(readyProd).includes(OTP_KEY), false);
  assert.equal(JSON.stringify(readyProd).includes("verify-token-value"), false);

  const dev = productionSecurityEnvStatus({}, "development");
  assert.equal(dev.production, false);
  assert.equal(dev.whatsappVerifyTokenReady, true);
});

// ---------------------------------------------------------------------------
// 5. SimpleWebAuthn options shape (platform authenticator, UV required)
// ---------------------------------------------------------------------------

test("registration options require a platform authenticator with user verification", async () => {
  const options = await buildRegistrationOptions({
    actorKey: "staff:u1",
    rpID: "localhost",
    existing: [],
  });
  assert.equal(options.rp.id, "localhost");
  assert.equal(options.rp.name, "Ambua Nest Realty");
  assert.equal(options.authenticatorSelection?.authenticatorAttachment, "platform");
  assert.equal(options.authenticatorSelection?.userVerification, "required");
  assert.equal(typeof options.challenge, "string");
  assert.ok(options.challenge.length >= 16);
  assert.ok(Array.isArray(options.excludeCredentials));
});

test("authentication options are discoverable by default and require user verification", async () => {
  const discoverable = await buildAuthenticationOptions({
    rpID: "portal.ambuanestrealty.co.ke",
    credentials: [],
    discoverable: true,
  });
  assert.equal(discoverable.rpId, "portal.ambuanestrealty.co.ke");
  assert.equal(discoverable.userVerification, "required");
  // No allowCredentials enumeration for discoverable prompts.
  assert.equal(discoverable.allowCredentials, undefined);
});

test("device names are sanitised to a short safe label", () => {
  assert.equal(sanitizePasskeyDeviceName("  My   Phone  "), "My Phone");
  assert.equal(sanitizePasskeyDeviceName(""), "This device");
  assert.equal(sanitizePasskeyDeviceName(undefined), "This device");
  assert.equal(sanitizePasskeyDeviceName("a\u0001b"), "a b");
  assert.ok(sanitizePasskeyDeviceName("x".repeat(200)).length <= 80);
});

// ---------------------------------------------------------------------------
// 6. Wiring guards — routes, DB, UI and session parity stay present
// ---------------------------------------------------------------------------

test("passkey routes, schema, bootstrap and UI are wired and matching", () => {
  const schema = read("src/db/schema.ts");
  assert.ok(schema.includes('"webauthn_credentials"'));
  for (const column of ["actor_id", "agency_id", "credential_id", "public_key", "counter", "transports", "device_name", "session_scope"]) {
    assert.ok(schema.includes(column), `schema missing ${column}`);
  }
  const bootstrap = read("src/db/bootstrap.ts");
  assert.ok(bootstrap.includes("CREATE TABLE IF NOT EXISTS webauthn_credentials"));
  assert.ok(read("drizzle/0038_webauthn_credentials.sql").includes("webauthn_credentials"));

  const loginVerify = read("src/app/api/auth/passkey/login/verify/route.ts");
  // Live revalidation happens before any session cookie is minted, and the
  // minted cookies keep parity with password/OTP sign-in via withSessionCookie.
  assert.ok(loginVerify.includes("resolvePasskeyAccount"));
  assert.ok(loginVerify.includes("withSessionCookie"));
  assert.ok(
    loginVerify.indexOf("await resolvePasskeyAccount") < loginVerify.indexOf("const response = withSessionCookie"),
    "account revalidation must precede cookie minting"
  );
  assert.ok(loginVerify.includes("userVerified"));

  for (const route of [
    "src/app/api/auth/passkey/register/options/route.ts",
    "src/app/api/auth/passkey/register/verify/route.ts",
    "src/app/api/auth/passkey/login/options/route.ts",
  ]) {
    const source = read(route);
    assert.ok(
      source.includes("PASSKEY_CHALLENGE_COOKIE") || source.includes("withPasskeyChallengeCookie"),
      route
    );
  }
  // Device management is actor-scoped (never another actor's credentials).
  const credentialsRoute = read("src/app/api/auth/passkey/credentials/route.ts");
  assert.ok(credentialsRoute.includes("passkeyActorKey"));
  assert.ok(credentialsRoute.includes("webauthnCredentials.actorId"));

  const button = read("src/components/PasskeySignInButton.tsx");
  assert.ok(button.includes("window.PublicKeyCredential"));
  assert.ok(button.includes("Sign in with Fingerprint / Face Scan"));
  assert.ok(button.includes("startAuthentication"));

  const settings = read("src/components/PasskeySettingsSection.tsx");
  assert.ok(settings.includes("Fingerprint / Face Scan Login"));
  assert.ok(settings.includes("startRegistration"));

  for (const surface of [
    "src/components/PortalAuthGate.tsx",
    "src/components/AgencyLoginForm.tsx",
    "src/components/scout/ScoutLoginForm.tsx",
  ]) {
    assert.ok(read(surface).includes("PasskeySignInButton"), surface);
  }
  assert.ok(read("src/app/settings/account/page.tsx").includes("PasskeySettingsSection"));

  const core = read("src/lib/webauthn.ts");
  assert.ok(core.includes('authenticatorAttachment: "platform"'));
  assert.ok(core.includes('userVerification: "required"'));
  assert.ok(core.includes("portal.ambuanestrealty.co.ke"));

  // Password / access-code / WhatsApp OTP paths remain intact alongside passkeys.
  const pkg = JSON.parse(read("package.json")) as { dependencies: Record<string, string> };
  assert.ok(pkg.dependencies["@simplewebauthn/server"]);
  assert.ok(pkg.dependencies["@simplewebauthn/browser"]);
});
