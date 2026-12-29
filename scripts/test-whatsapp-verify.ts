/**
 * WhatsApp `hub.challenge` verification — unit tests.
 *
 * Regression cover for the production 403 on
 * `GET /api/whatsapp/webhook?hub.mode=subscribe&hub.verify_token=…` where the
 * environment variable was set correctly but carried a trailing newline /
 * wrapping quotes / a non-breaking space, so a plain `===` comparison failed.
 *
 * No database needed. Run: npm run test:whatsapp-verify
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  WHATSAPP_VERIFY_TOKEN_ENV_KEYS,
  configuredVerifyTokens,
  evaluateVerifyHandshake,
  formatVerifyDebugLine,
  normalizeVerifyToken,
  verifyTokenFingerprint,
} from "../src/lib/whatsapp-verify";

const TOKEN = "ambua_wa_verify_9xK4mP2vR7tL8nOq";

function params(qs: string) {
  return new URLSearchParams(qs);
}

const GOOD_QUERY = `hub.mode=subscribe&hub.verify_token=${TOKEN}&hub.challenge=12345`;

/** Only the handle for the token(s) under test; nothing else leaks in. */
function env(values: Record<string, string> = {}): NodeJS.ProcessEnv {
  return { ...values } as NodeJS.ProcessEnv;
}

test("normalizeVerifyToken strips formatting noise but never changes the token", () => {
  assert.equal(normalizeVerifyToken(TOKEN), TOKEN);
  assert.equal(normalizeVerifyToken(`  ${TOKEN}\n`), TOKEN);
  assert.equal(normalizeVerifyToken(`"${TOKEN}"`), TOKEN);
  assert.equal(normalizeVerifyToken(`'${TOKEN}'`), TOKEN);
  assert.equal(normalizeVerifyToken(`\u201c${TOKEN}\u201d`), TOKEN); // smart quotes
  assert.equal(normalizeVerifyToken(`${TOKEN}\u00a0`), TOKEN); // NBSP
  assert.equal(normalizeVerifyToken(`\ufeff${TOKEN}`), TOKEN); // BOM
  assert.equal(normalizeVerifyToken(`${TOKEN}\u200b`), TOKEN); // zero-width space
  assert.equal(normalizeVerifyToken(null), "");
  assert.equal(normalizeVerifyToken(undefined), "");
  assert.equal(normalizeVerifyToken("   "), "");
  // Case matters: normalisation must not make a different token valid.
  assert.notEqual(normalizeVerifyToken(TOKEN.toUpperCase()), TOKEN);
});

test("normalizeVerifyToken does not paper over a genuinely different token", () => {
  const result = evaluateVerifyHandshake(params(GOOD_QUERY), {
    env: env({ WHATSAPP_VERIFY_TOKEN: "ambua_wa_verify_somethingElse" }),
  });
  assert.equal(result.ok, false);
  assert.equal(result.status, 403);
  assert.equal(result.reason, "token_mismatch");
});

test("the exact reported request verifies", () => {
  const result = evaluateVerifyHandshake(params(GOOD_QUERY), {
    env: env({ WHATSAPP_VERIFY_TOKEN: TOKEN }),
  });
  assert.equal(result.ok, true);
  assert.equal(result.status, 200);
  assert.equal(result.challenge, "12345");
});

test("a host that stores the variable with formatting noise still verifies", () => {
  for (const stored of [`${TOKEN}\n`, ` ${TOKEN} `, `"${TOKEN}"`, `${TOKEN}\u00a0`, `"${TOKEN}"\r\n`]) {
    const result = evaluateVerifyHandshake(params(GOOD_QUERY), {
      env: env({ WHATSAPP_VERIFY_TOKEN: stored }),
    });
    assert.equal(result.ok, true, `expected ok for stored value ${JSON.stringify(stored)}`);
  }
});

test("the provided token is normalised too", () => {
  const result = evaluateVerifyHandshake(
    params(`hub.mode=subscribe&hub.verify_token=${encodeURIComponent(` ${TOKEN} `)}&hub.challenge=12345`),
    { env: env({ WHATSAPP_VERIFY_TOKEN: TOKEN }) }
  );
  assert.equal(result.ok, true);
});

test("every accepted variable name works, including the legacy alias", () => {
  for (const key of WHATSAPP_VERIFY_TOKEN_ENV_KEYS) {
    const result = evaluateVerifyHandshake(params(GOOD_QUERY), { env: env({ [key]: TOKEN }) });
    assert.equal(result.ok, true, `expected ${key} to be honoured`);
  }
  // The alias is what `/api/webhooks/whatsapp` used to accept but
  // `/api/whatsapp/webhook` did not — the two paths now agree.
  assert.deepEqual(configuredVerifyTokens(env({ WHATSAPP_WEBHOOK_VERIFY_TOKEN: TOKEN })), [TOKEN]);
});

test("no configured token is a 503, not a 403 (a mismatched token is a 403)", () => {
  const result = evaluateVerifyHandshake(params(GOOD_QUERY), { env: env() });
  assert.equal(result.ok, false);
  assert.equal(result.status, 503);
  assert.equal(result.reason, "not_configured");
});

test("the legacy shared secret is only a non-production convenience", () => {
  const legacy = params(`hub.mode=subscribe&hub.verify_token=ambua-nest-verify&hub.challenge=1`);
  assert.equal(evaluateVerifyHandshake(legacy, { env: env(), allowLegacyFallback: true }).ok, true);
  assert.equal(evaluateVerifyHandshake(legacy, { env: env(), allowLegacyFallback: false }).status, 503);
});

test("mode and challenge are still enforced", () => {
  const envTokens = env({ WHATSAPP_VERIFY_TOKEN: TOKEN });
  const badMode = evaluateVerifyHandshake(
    params(`hub.mode=unsubscribe&hub.verify_token=${TOKEN}&hub.challenge=1`),
    { env: envTokens }
  );
  assert.equal(badMode.status, 403);
  assert.equal(badMode.reason, "bad_mode");

  const noChallenge = evaluateVerifyHandshake(
    params(`hub.mode=subscribe&hub.verify_token=${TOKEN}`),
    { env: envTokens }
  );
  assert.equal(noChallenge.status, 403);
  assert.equal(noChallenge.reason, "missing_challenge");

  const emptyToken = evaluateVerifyHandshake(
    params(`hub.mode=subscribe&hub.verify_token=&hub.challenge=1`),
    { env: envTokens }
  );
  assert.equal(emptyToken.status, 403);
  // A deployment with no token at all must never accept an empty one.
  assert.equal(
    evaluateVerifyHandshake(params(`hub.mode=subscribe&hub.verify_token=&hub.challenge=1`), {
      env: env(),
      allowLegacyFallback: true,
    }).ok,
    false
  );
});

test("an agency routing key can add its own token without weakening the platform one", () => {
  const agencyToken = "agency-specific-token-123";
  const byAgency = evaluateVerifyHandshake(
    params(`hub.mode=subscribe&hub.verify_token=${agencyToken}&hub.challenge=9`),
    { env: env({ WHATSAPP_VERIFY_TOKEN: TOKEN }), agencyTokens: [agencyToken] }
  );
  assert.equal(byAgency.ok, true);
  assert.equal(byAgency.challenge, "9");

  const byPlatform = evaluateVerifyHandshake(params(GOOD_QUERY), {
    env: env({ WHATSAPP_VERIFY_TOKEN: TOKEN }),
    agencyTokens: [agencyToken],
  });
  assert.equal(byPlatform.ok, true);

  const byNothing = evaluateVerifyHandshake(params(GOOD_QUERY), {
    env: env({ WHATSAPP_VERIFY_TOKEN: TOKEN }),
    agencyTokens: ["nope"],
  });
  assert.equal(byNothing.ok, true, "the platform token must still verify");
});

test("the debug line identifies the mismatch without printing any token", () => {
  const okLine = formatVerifyDebugLine(
    evaluateVerifyHandshake(params(GOOD_QUERY), { env: env({ WHATSAPP_VERIFY_TOKEN: TOKEN }) })
  );
  assert.match(okLine, /^\[WA Verify Debug\]/);
  assert.match(okLine, /outcome=ok/);
  assert.match(okLine, /env=\[WHATSAPP_VERIFY_TOKEN\]/);
  assert.ok(!okLine.includes(TOKEN), "the raw token must never be logged");

  const badLine = formatVerifyDebugLine(
    evaluateVerifyHandshake(params(GOOD_QUERY), { env: env({ WHATSAPP_VERIFY_TOKEN: "other" }) })
  );
  assert.match(badLine, /outcome=token_mismatch/);
  assert.match(badLine, /provided\(len=\d+ sha256=[0-9a-f]{12}\)/);
  assert.match(badLine, /expected=\[/);
  assert.ok(!badLine.includes("other"));
  assert.notEqual(
    verifyTokenFingerprint(TOKEN),
    verifyTokenFingerprint("other"),
    "fingerprints must distinguish tokens"
  );
  assert.equal(verifyTokenFingerprint(""), "none");
});
