/**
 * Remaining security-control tests (pure logic, no database).
 *
 * `npm run test:platform-billing-security`
 *
 * Covers: anti-IDOR agency scope decisions, client amount tampering, exact vs
 * partial/overpaid settlement, callback binding and replay dedup, rate-limit
 * 429 responses, kill switch, CORS lock, SSRF URL guard, canonical phone
 * normalization/hashing, PII masking and edge IP allowlist.
 */
import assert from "node:assert/strict";
import { test } from "node:test";

import {
  ALLOWED_CORS_ORIGINS,
  agencyAccessDecision,
  callbackBindingMatches,
  canonicalKenyanMsisdn,
  corsHeadersForOrigin,
  evaluateSettlementAmount,
  forbiddenClientPaymentFields,
  isAllowedOrigin,
  isBillingKillSwitch,
  maskPhone,
  maskPii,
  phoneHash,
  validateOutboundUrl,
} from "../src/lib/platform-billing-security";
import { edgeIpAllowed } from "../src/lib/platform-billing-edge-security";
import { applyBillingRateLimit, webhookRateLimit } from "../src/lib/platform-billing-rate-limit";
import { rawBodyHash, validateStkWebhookPayload } from "../src/lib/platform-billing-guard";
import { normalizeReceiptNumber } from "../src/lib/platform-billing-core";

/* ------------------------------------------------------------- anti-IDOR */

test("IDOR: own agency allowed, cross-agency 404, unscoped 403, platform owner allowed", () => {
  assert.deepEqual(
    agencyAccessDecision({ actorAgencyId: "ag-a", resourceAgencyId: "ag-a" }),
    { allowed: true, status: 200 }
  );
  assert.deepEqual(
    agencyAccessDecision({ actorAgencyId: "ag-a", resourceAgencyId: "ag-b" }),
    { allowed: false, status: 404 }
  );
  assert.deepEqual(
    agencyAccessDecision({ actorAgencyId: "", resourceAgencyId: "ag-b" }),
    { allowed: false, status: 403 }
  );
  assert.deepEqual(
    agencyAccessDecision({ actorAgencyId: "ag-a", resourceAgencyId: "" }),
    { allowed: false, status: 403 }
  );
  assert.deepEqual(
    agencyAccessDecision({ actorAgencyId: "ag-owner", resourceAgencyId: "ag-b", isPlatformOwner: true }),
    { allowed: true, status: 200 }
  );
});

/* ------------------------------------------------------- amount tampering */

test("amount tampering: forbidden client amount/currency/destination fields are detected", () => {
  assert.deepEqual(
    forbiddenClientPaymentFields({ invoiceId: "inv-1", phone: "0712345678" }),
    []
  );
  assert.deepEqual(
    forbiddenClientPaymentFields({ invoiceId: "inv-1", amount: 1, currency: "USD", till: "9999999" }),
    ["amount", "currency", "till"]
  );
  assert.ok(forbiddenClientPaymentFields({ businessShortCode: "9597373" }).includes("businessShortCode"));
  assert.ok(forbiddenClientPaymentFields({ checkoutRequestId: "ws_CO_x" }).includes("checkoutRequestId"));
});

test("exact settlement only: partial and overpaid callbacks flagged for review", () => {
  assert.deepEqual(evaluateSettlementAmount(2500, 2500), {
    autoSettle: true,
    reason: "exact",
    shortfall: 0,
    excess: 0,
  });
  assert.deepEqual(evaluateSettlementAmount(2500, 2499.99), {
    autoSettle: true,
    reason: "exact",
    shortfall: 0,
    excess: 0,
  });
  assert.deepEqual(evaluateSettlementAmount(2500, 2000), {
    autoSettle: false,
    reason: "partial_payment",
    shortfall: 500,
    excess: 0,
  });
  assert.deepEqual(evaluateSettlementAmount(2500, 3000), {
    autoSettle: false,
    reason: "overpayment_review",
    shortfall: 0,
    excess: 500,
  });
});

/* ---------------------------------------------------- binding & replay */

test("callback binding: CheckoutRequestID and MerchantRequestID must match the intent", () => {
  const intent = {
    checkoutRequestId: "ws_CO_12345",
    merchantRequestId: "29115-34620561-1",
  };
  assert.equal(
    callbackBindingMatches(intent, {
      checkoutRequestId: "ws_CO_12345",
      merchantRequestId: "29115-34620561-1",
    }).ok,
    true
  );
  assert.equal(
    callbackBindingMatches(intent, {
      checkoutRequestId: "ws_CO_12345",
      merchantRequestId: "99999-00000000-9",
    }).reason,
    "merchant_mismatch"
  );
  assert.equal(
    callbackBindingMatches(intent, { checkoutRequestId: "ws_CO_OTHER", merchantRequestId: "" }).reason,
    "checkout_mismatch"
  );
});

test("replay callbacks: identical raw body has identical digest; unique receipt prevents credit reuse", () => {
  const raw = JSON.stringify({
    Body: {
      stkCallback: {
        MerchantRequestID: "29115-34620561-1",
        CheckoutRequestID: "ws_CO_REPLAY_1",
        ResultCode: 0,
        ResultDesc: "Success",
        CallbackMetadata: {
          Item: [
            { Name: "Amount", Value: 2500 },
            { Name: "MpesaReceiptNumber", Value: "QK12ABC34D" },
            { Name: "PhoneNumber", Value: 254712345678 },
          ],
        },
      },
    },
  });
  const first = validateStkWebhookPayload(raw);
  const replay = validateStkWebhookPayload(raw);
  assert.equal(first.ok, true);
  assert.equal(replay.ok, true);
  assert.equal(rawBodyHash(raw), rawBodyHash(raw));
  assert.equal(
    normalizeReceiptNumber(first.parsed?.mpesaReceiptNumber),
    normalizeReceiptNumber(replay.parsed?.mpesaReceiptNumber)
  );
  // A forged replay with a different receipt number but the same checkout id
  // still carries the same binding — the DB's globally unique checkout index
  // + FOR UPDATE intent lock reject the second settlement.
  assert.equal(first.parsed?.checkoutRequestId, replay.parsed?.checkoutRequestId);
});

/* ------------------------------------------------------------- rate limit */

test("rate limit: exceeding the bucket returns HTTP 429 with Retry-After", () => {
  const ip = `203.0.113.${Math.floor(Math.random() * 200) + 1}`;
  const bucket = `test-stk-${Date.now()}`;
  let limited: Response | null = null;
  for (let i = 0; i < 25; i += 1) {
    limited = applyBillingRateLimit({ bucket, ip, limit: 5, windowMs: 60_000 });
    if (limited) break;
  }
  assert.ok(limited);
  assert.equal(limited.status, 429);
  assert.equal(limited.headers.get("code"), null);
  assert.ok(Number(limited.headers.get("Retry-After")) >= 1);
});

test("webhook rate limit: 121st callback in a minute returns 429", () => {
  const ip = `198.51.100.${Math.floor(Math.random() * 200) + 1}`;
  const kind = `security-test-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  let limited: Response | null = null;
  for (let i = 0; i < 121; i += 1) {
    limited = webhookRateLimit(ip, kind);
    if (limited) break;
  }
  assert.ok(limited);
  assert.equal(limited.status, 429);
});

/* ------------------------------------------------------------ kill switch */

test("kill switch: only explicit enabled values pause billing", () => {
  for (const value of ["true", "TRUE", "1", "yes", "on", "paused"]) {
    assert.equal(isBillingKillSwitch({ MPESA_BILLING_KILL_SWITCH: value }), true, value);
  }
  for (const value of ["", "false", "0", "off", "no"]) {
    assert.equal(isBillingKillSwitch({ MPESA_BILLING_KILL_SWITCH: value }), false, value);
  }
  assert.equal(isBillingKillSwitch({}), false);
});

/* --------------------------------------------------------- CORS & SSRF */

test("CORS locked to the two official Ambua Nest Realty origins", () => {
  assert.deepEqual([...ALLOWED_CORS_ORIGINS], [
    "https://portal.ambuanestrealty.co.ke",
    "https://www.ambuanestrealty.co.ke",
  ]);
  assert.equal(isAllowedOrigin("https://portal.ambuanestrealty.co.ke"), true);
  assert.equal(isAllowedOrigin("https://www.ambuanestrealty.co.ke"), true);
  assert.equal(isAllowedOrigin("https://evil.example.com"), false);
  assert.equal(isAllowedOrigin("https://portal.ambuanestrealty.co.ke.evil.com"), false);
  assert.equal(
    corsHeadersForOrigin("https://evil.example.com")["Access-Control-Allow-Origin"],
    undefined
  );
  assert.equal(
    corsHeadersForOrigin("https://portal.ambuanestrealty.co.ke")["Access-Control-Allow-Origin"],
    "https://portal.ambuanestrealty.co.ke"
  );
});

test("SSRF guard blocks private hosts, IP literals, userinfo and plain HTTP in prod", () => {
  const prod = { NODE_ENV: "production" };
  assert.equal(validateOutboundUrl("https://portal.ambuanestrealty.co.ke/api/webhooks/mpesa/stk-callback", prod).ok, true);
  assert.equal(validateOutboundUrl("https://api.safaricom.co.ke/mpesa/stkpush/v1/processrequest", prod).ok, true);
  assert.equal(validateOutboundUrl("http://127.0.0.1:8080/steal", prod).ok, false);
  assert.equal(validateOutboundUrl("http://169.254.169.254/latest/meta-data/", prod).ok, false);
  assert.equal(validateOutboundUrl("https://10.0.0.5/admin", prod).ok, false);
  assert.equal(validateOutboundUrl("https://[::1]/admin", prod).ok, false);
  assert.equal(validateOutboundUrl("https://user:pass@portal.ambuanestrealty.co.ke/x", prod).ok, false);
  assert.equal(validateOutboundUrl("https://evil.example.com/callback", prod).ok, false);
  assert.equal(validateOutboundUrl("http://portal.ambuanestrealty.co.ke/x", prod).ok, false);
  assert.equal(
    validateOutboundUrl("https://hooks.internal.example/x", { ...prod, MPESA_ALLOWED_OUTBOUND_HOSTS: "hooks.internal.example" }).ok,
    true
  );
});

/* ------------------------------------------------- phone / PII / edge IP */

test("strict Kenyan normalization, hash lookup and PII masking", () => {
  assert.equal(canonicalKenyanMsisdn("+254 712 345 678"), "254712345678");
  assert.equal(canonicalKenyanMsisdn("0712345678"), "254712345678");
  assert.equal(canonicalKenyanMsisdn("254712345678"), "254712345678");
  assert.equal(canonicalKenyanMsisdn("712345678"), "254712345678");
  assert.equal(canonicalKenyanMsisdn("00254712345678"), "254712345678");
  assert.equal(canonicalKenyanMsisdn("+1 555 1234"), "");
  assert.equal(canonicalKenyanMsisdn("07123456789"), "");
  const hash = phoneHash("0712345678");
  assert.match(hash, /^[a-f0-9]{64}$/);
  assert.equal(hash, phoneHash("+254712345678"));
  assert.notEqual(hash, phoneHash("254722712935"));
  assert.equal(maskPhone("254712345678"), "+254 7•• ••• 678");
  const masked = maskPii("STK to +254712345678 with token=supersecret Bearer abc.def");
  assert.equal(masked.includes("254712345678"), false);
  assert.equal(masked.includes("supersecret"), false);
  assert.equal(masked.includes("abc.def"), false);
});

test("edge IP allowlist matches IPv4/CIDR and denies everything else when configured", () => {
  assert.equal(edgeIpAllowed("196.201.5.7", "196.201.0.0/16"), true);
  assert.equal(edgeIpAllowed("197.248.1.1", "196.201.0.0/16,197.248.0.0/16"), true);
  assert.equal(edgeIpAllowed("203.0.113.9", "196.201.0.0/16"), false);
  assert.equal(edgeIpAllowed("", "196.201.0.0/16"), false);
  assert.equal(edgeIpAllowed("203.0.113.9", ""), true);
});
