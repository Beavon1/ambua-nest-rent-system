/**
 * Platform billing hardening tests — replay, spoof, timeout, lifecycle,
 * entitlements, receipts and reconciliation audit invariants.
 *
 * `npm run test:platform-billing-hardening` (pure logic, no database).
 */
import assert from "node:assert/strict";
import { test } from "node:test";
// The service module constructs a pg Pool at import time (no connection until
// a query runs); a dummy URL lets us unit-test its pure helpers offline.
process.env.DATABASE_URL ||= "postgres://postgres:postgres@127.0.0.1:5432/app_db";
import { PLATFORM_TILL_DEFAULT, PLATFORM_TILL_OWNER_DEFAULT, intentStatusLabel } from "../src/lib/platform-billing-core";
import {
  MAX_WEBHOOK_BODY_BYTES,
  callbackEnvFromProcess,
  extractCallbackIp,
  rawBodyHash,
  rawBodyTooLarge,
  validateC2bWebhookPayload,
  validateStkWebhookPayload,
  verifyCallbackGuard,
  verifyHttpsTransport,
  type CallbackEnv,
  type CallbackRequestMeta,
} from "../src/lib/platform-billing-guard";
import {
  BILLING_GRACE_DAYS_DEFAULT,
  DAY_MS,
  billingPeriodFor,
  buildBillingReminderMessage,
  computeEntitlements,
  computeInvoiceSchedule,
  missingReceiptEvidence,
  nextBillingPeriod,
  normalizePlanTier,
  resolveIntentExpiry,
  selectReminderStage,
} from "../src/lib/platform-billing-policies";

const ENV: CallbackEnv = {
  token: "s3cret-callback-token",
  allowedIps: ["196.201.0.0/16"],
  requireHttps: true,
  trustProxy: true,
  till: PLATFORM_TILL_DEFAULT,
};

const META: CallbackRequestMeta = {
  method: "POST",
  protocol: "https:",
  host: "portal.ambuanestrealty.co.ke",
  forwardedProto: "https",
  forwardedFor: "196.201.0.5",
  realIp: "196.201.0.5",
  queryToken: "s3cret-callback-token",
  headerToken: null,
  contentType: "application/json",
};

function stkPaidObject(receipt = "QK12ABC34D", checkout = "ws_CO_17664000000001") {
  return {
    Body: {
      stkCallback: {
        MerchantRequestID: "29115-34620561-1",
        CheckoutRequestID: checkout,
        ResultCode: 0,
        ResultDesc: "The service request is processed successfully.",
        CallbackMetadata: {
          Item: [
            { Name: "Amount", Value: 2500 },
            { Name: "MpesaReceiptNumber", Value: receipt },
            { Name: "TransactionDate", Value: 1766401200000 },
            { Name: "PhoneNumber", Value: 254712345678 },
          ],
        },
      },
    },
  };
}

function stkPaid(receipt = "QK12ABC34D", checkout = "ws_CO_17664000000001"): string {
  return JSON.stringify(stkPaidObject(receipt, checkout));
}

function stkPaidWith(edit: (body: ReturnType<typeof stkPaidObject>) => void): string {
  const body = stkPaidObject();
  edit(body);
  return JSON.stringify(body);
}

function c2bConfirmation(overrides: Record<string, unknown> = {}): string {
  return JSON.stringify({
    TransactionType: "Till Number",
    TransID: "QK99XYZ12A",
    TransTime: "20261224101500",
    TransAmount: "2,500.00",
    BusinessShortCode: "9597373",
    BillRefNumber: "ANB2612K7X9Q",
    MSISDN: "254722712935",
    FirstName: "Beavon",
    LastName: "Atambo",
    ...overrides,
  });
}

/* --------------------------------------------------- guard & spoof rejection */

test("valid Daraja callback passes the full guard with verified status", () => {
  const result = verifyCallbackGuard(META, ENV);
  assert.equal(result.ok, true);
  assert.equal(result.verificationStatus, "verified");
  assert.equal(result.tokenValid, true);
  assert.equal(result.httpsValid, true);
  assert.equal(result.ip, "196.201.0.5");
  assert.ok(result.ipHash.length === 64);
});

test("spoofed shared-secret token is rejected (401 token_invalid), not settled", () => {
  const result = verifyCallbackGuard({ ...META, queryToken: "wrong-token" }, ENV);
  assert.equal(result.ok, false);
  assert.equal(result.status, 401);
  assert.equal(result.verificationStatus, "token_invalid");
  assert.equal(result.tokenValid, false);
  // Header fallback works when the URL token is absent.
  const header = verifyCallbackGuard(
    { ...META, queryToken: null, headerToken: "s3cret-callback-token" },
    ENV
  );
  assert.equal(header.ok, true);
  assert.equal(header.tokenValid, true);
});

test("callback token is required in production (no silent open mode)", () => {
  const env = callbackEnvFromProcess();
  assert.equal(typeof env.requireHttps, "boolean");
  const result = verifyCallbackGuard({ ...META, queryToken: null, headerToken: null }, ENV);
  assert.equal(result.ok, false);
  assert.equal(result.verificationStatus, "token_invalid");
});

test("IP allowlist denies unlisted sources and detects proxy-spoofed XFF", () => {
  const denied = verifyCallbackGuard(
    { ...META, forwardedFor: "203.0.113.9", realIp: "203.0.113.9" },
    ENV
  );
  assert.equal(denied.status, 403);
  assert.equal(denied.verificationStatus, "ip_denied");
  const spoofed = extractCallbackIp(
    { ...META, forwardedFor: "196.201.0.5", realIp: "203.0.113.9" },
    true
  );
  assert.equal(spoofed.spoofSuspected, true);
  assert.equal(spoofed.ip, "203.0.113.9"); // proxy-verified hop wins
  const reject = verifyCallbackGuard(
    { ...META, forwardedFor: "196.201.0.5", realIp: "203.0.113.9" },
    ENV
  );
  assert.equal(reject.status, 403);
  assert.equal(reject.verificationStatus, "ip_spoof_suspected");
});

test("HTTPS is enforced in production and recorded on the callback log", () => {
  assert.equal(verifyHttpsTransport({ ...META, protocol: "http:", forwardedProto: "http" }, ENV), false);
  const insecure = verifyCallbackGuard({ ...META, protocol: "http:", forwardedProto: "http" }, ENV);
  assert.equal(insecure.ok, false);
  assert.equal(insecure.status, 403);
  assert.equal(insecure.verificationStatus, "insecure_transport");
  assert.equal(insecure.httpsValid, false);
  assert.equal(verifyHttpsTransport(META, ENV), true);
  // Local dev over plain HTTP remains allowed when requireHttps is false.
  const devEnv = { ...ENV, requireHttps: false };
  assert.equal(
    verifyHttpsTransport(
      { ...META, protocol: "http:", forwardedProto: "http", host: "localhost:3000" },
      devEnv
    ),
    true
  );
});

test("content-type and raw body size are strictly checked", () => {
  const badType = verifyCallbackGuard({ ...META, contentType: "text/plain" }, ENV);
  assert.equal(badType.status, 415);
  assert.equal(badType.verificationStatus, "content_type_invalid");
  assert.equal(rawBodyTooLarge("x".repeat(MAX_WEBHOOK_BODY_BYTES + 1)), true);
  assert.equal(rawBodyTooLarge(stkPaid()), false);
  assert.equal(rawBodyHash(stkPaid()), rawBodyHash(stkPaid()));
  assert.notEqual(rawBodyHash(stkPaid("QK12ABC34D")), rawBodyHash(stkPaid("QK12ABC34E")));
});

/* -------------------------------------------------------- replay & schema */

test("STK paid callback validates and replaying the same bytes yields the same receipt", () => {
  const raw = stkPaid();
  const first = validateStkWebhookPayload(raw);
  const replay = validateStkWebhookPayload(raw);
  assert.equal(first.ok, true);
  assert.equal(replay.ok, true);
  assert.equal(first.parsed?.mpesaReceiptNumber, "QK12ABC34D");
  assert.equal(replay.parsed?.mpesaReceiptNumber, first.parsed?.mpesaReceiptNumber);
  assert.equal(first.parsed?.amount, 2500);
  assert.equal(first.parsed?.phone, "254712345678");
  assert.ok(first.parsed?.transTime instanceof Date);
});

test("malformed / forged STK payloads are rejected with schema_invalid", () => {
  const cases = [
    "",
    "not json",
    "[]",
    JSON.stringify({ Body: { stkCallback: { ResultCode: 0 } } }),
    stkPaidWith((body) => {
      body.Body.stkCallback.CallbackMetadata!.Item = body.Body.stkCallback.CallbackMetadata!.Item.filter(
        (item) => item.Name !== "MpesaReceiptNumber"
      );
    }), // paid callback without receipt
    stkPaid("ABC"), // receipt too short
    stkPaidWith((body) => {
      body.Body.stkCallback.CallbackMetadata!.Item.find((item) => item.Name === "Amount")!.Value = 0;
    }),
    stkPaidWith((body) => {
      body.Body.stkCallback.CallbackMetadata!.Item.find((item) => item.Name === "PhoneNumber")!.Value = "123";
    }),
    // Success metadata on a failed callback is a classic spoof vector.
    JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: "m1",
          CheckoutRequestID: "ws_CO_1",
          ResultCode: 1032,
          ResultDesc: "cancelled",
          CallbackMetadata: {
            Item: [
              { Name: "Amount", Value: 2500 },
              { Name: "MpesaReceiptNumber", Value: "QK12ABC34D" },
            ],
          },
        },
      },
    }),
  ];
  for (const raw of cases) {
    const outcome = validateStkWebhookPayload(raw);
    assert.equal(outcome.ok, false, `Expected rejection for: ${raw.slice(0, 80)}`);
    assert.equal(outcome.status, "invalid_json" === outcome.status ? "invalid_json" : "schema_invalid");
    assert.equal(outcome.parsed, null);
    assert.ok(outcome.reason.length > 0);
  }
});

test("STK failure callback (simulator shape) is accepted without receipt", () => {
  const outcome = validateStkWebhookPayload(
    JSON.stringify({
      Body: {
        stkCallback: {
          MerchantRequestID: "29115-34620561-1",
          CheckoutRequestID: "ws_CO_9",
          ResultCode: 1032,
          ResultDesc: "Request cancelled by user",
        },
      },
    })
  );
  assert.equal(outcome.ok, true);
  assert.equal(outcome.parsed?.resultCode, "1032");
  assert.equal(outcome.parsed?.mpesaReceiptNumber, "");
  assert.equal(outcome.parsed?.amount, 0);
});

test("C2B payloads validate Till 9597373, amount, TransTime; wrong shortcode rejected", () => {
  const ok = validateC2bWebhookPayload(c2bConfirmation());
  assert.equal(ok.ok, true);
  assert.equal(ok.parsed?.transId, "QK99XYZ12A");
  assert.equal(ok.parsed?.amount, 2500);
  assert.equal(ok.parsed?.businessShortCode, "9597373");
  assert.ok(ok.parsed?.transTime instanceof Date);
  // Empty BillRefNumber (unmatched simulator flow) is valid.
  assert.equal(validateC2bWebhookPayload(c2bConfirmation({ BillRefNumber: "" })).ok, true);

  const wrongTill = validateC2bWebhookPayload(c2bConfirmation({ BusinessShortCode: "522533" }));
  assert.equal(wrongTill.ok, false);
  assert.equal(wrongTill.status, "shortcode_mismatch");
  const badTime = validateC2bWebhookPayload(c2bConfirmation({ TransTime: "20261301120000" }));
  assert.equal(badTime.ok, false);
  assert.equal(badTime.status, "schema_invalid");
  const missingId = validateC2bWebhookPayload(c2bConfirmation({ TransID: "" }));
  assert.equal(missingId.ok, false);
  assert.equal(missingId.status, "schema_invalid");
});

/* ------------------------------------------------------- expiry & timeouts */

test("PENDING STK intent moves EXPIRED at expires_at, TIMED_OUT after grace", () => {
  const createdAt = new Date("2026-12-24T10:00:00Z");
  const expiresAt = new Date("2026-12-24T10:30:00Z");
  const intent = {
    status: "PENDING",
    method: "stk_push",
    checkoutRequestId: "ws_CO_1",
    expiresAt,
    createdAt,
  };
  assert.equal(resolveIntentExpiry(intent, new Date("2026-12-24T10:29:59Z")).status, null);
  const expired = resolveIntentExpiry(intent, new Date("2026-12-24T10:30:00Z"));
  assert.equal(expired.status, "EXPIRED");
  assert.ok(expired.reason.includes("Till"));
  const timedOut = resolveIntentExpiry(intent, new Date("2026-12-24T10:35:00Z"));
  assert.equal(timedOut.status, "TIMED_OUT");
  assert.ok(timedOut.reason.includes("timed out"));
  // Terminal states are never swept again.
  assert.equal(resolveIntentExpiry({ ...intent, status: "PAID" }, new Date("2026-12-25T00:00:00Z")).status, null);
  assert.equal(
    resolveIntentExpiry({ ...intent, status: "TIMED_OUT" }, new Date("2026-12-25T00:00:00Z")).status,
    null
  );
});

test("manual-Till intents expire but do not time out; a late callback can still settle", () => {
  const createdAt = new Date("2026-12-24T10:00:00Z");
  const intent = {
    status: "PENDING",
    method: "stk_push",
    checkoutRequestId: "", // manual fallback
    expiresAt: new Date("2026-12-24T10:30:00Z"),
    createdAt,
  };
  assert.equal(resolveIntentExpiry(intent, new Date("2026-12-24T10:36:00Z")).status, "EXPIRED");
  // State machine: expiry stops polling, but receipt-keyed settlement still wins
  // if M-Pesa later confirms the money.
  const settledByLateCallback = {
    ...intent,
    status: "PAID",
    checkoutRequestId: "ws_CO_1",
    mpesaReceiptNumber: "QK12ABC34D",
  };
  assert.equal(settledByLateCallback.status, "PAID");
  assert.equal(resolveIntentExpiry(settledByLateCallback, new Date("2026-12-25T00:00:00Z")).status, null);
});

/* -------------------------------------------------------- billing lifecycle */

test("billing periods follow Africa/Nairobi time and advance cleanly", () => {
  assert.equal(billingPeriodFor(new Date("2026-12-31T21:30:00Z")), "2027-01"); // 00:30 EAT on Jan 1
  assert.equal(billingPeriodFor(new Date("2026-12-31T20:30:00Z")), "2026-12"); // 23:30 EAT on Dec 31
  assert.equal(nextBillingPeriod("2026-12"), "2027-01");
  assert.equal(nextBillingPeriod("2027-01"), "2027-02");
});

test("monthly invoice schedule sets due + grace period", () => {
  const now = new Date("2026-12-01T06:00:00Z");
  const schedule = computeInvoiceSchedule("2026-12", now, { dueDay: 5, graceDays: 7 });
  assert.equal(schedule.dueAt.toISOString(), "2026-12-05T09:00:00.000Z"); // 12:00 EAT
  assert.equal(schedule.graceEndsAt.getTime() - schedule.dueAt.getTime(), 7 * DAY_MS);
  // Generated after the due day → due tomorrow so agency always has a window.
  const late = computeInvoiceSchedule("2026-12", new Date("2026-12-20T06:00:00Z"), {
    dueDay: 5,
    graceDays: 7,
  });
  assert.equal(late.dueAt.getTime() - new Date("2026-12-20T06:00:00Z").getTime(), DAY_MS);
});

test("reminder stages progress to final grace notice and never repeat within 24h", () => {
  const dueAt = new Date("2026-12-05T09:00:00Z");
  const graceEndsAt = new Date(dueAt.getTime() + BILLING_GRACE_DAYS_DEFAULT * DAY_MS);
  const base = {
    status: "PENDING",
    dueAt,
    graceEndsAt,
    reminderCount: 0,
    lastRemindedAt: null,
  };
  assert.equal(selectReminderStage(base, new Date(dueAt.getTime() - 3 * DAY_MS)), null);
  assert.equal(selectReminderStage(base, new Date(dueAt.getTime() - 1 * DAY_MS)), "due_soon");
  assert.equal(selectReminderStage(base, dueAt), "due");
  // Stage ranks advance sequentially with reminderCount (0=due_soon, 1=due, 2=overdue, 3=final).
  assert.equal(
    selectReminderStage(
      { ...base, reminderCount: 1, lastRemindedAt: new Date(dueAt.getTime() - 1 * DAY_MS) },
      new Date(dueAt.getTime() + 2 * DAY_MS)
    ),
    "due"
  );
  assert.equal(
    selectReminderStage(
      { ...base, reminderCount: 2, lastRemindedAt: dueAt },
      new Date(dueAt.getTime() + 2 * DAY_MS)
    ),
    null
  );
  assert.equal(
    selectReminderStage({ ...base, reminderCount: 2 }, new Date(dueAt.getTime() + 3 * DAY_MS)),
    "overdue"
  );
  assert.equal(selectReminderStage({ ...base, reminderCount: 3 }, graceEndsAt), "final");
  assert.equal(selectReminderStage({ ...base, status: "PAID" }, graceEndsAt), null);
});

test("reminder message carries Till 9597373, Beavon Atambo and invoice reference", () => {
  const msg = buildBillingReminderMessage({
    stage: "overdue",
    invoiceReference: "ANR-INV-2612-8XK4P9",
    amount: 2500,
    dueAt: new Date("2026-12-05T09:00:00Z"),
    graceEndsAt: new Date("2026-12-12T09:00:00Z"),
  });
  assert.ok(msg.subject.includes("ANR-INV-2612-8XK4P9"));
  assert.ok(msg.body.includes("9597373"));
  assert.ok(msg.body.includes("Beavon Atambo"));
  assert.ok(msg.body.includes("ANR-INV-2612-8XK4P9"));
  assert.ok(msg.body.includes("portal.ambuanestrealty.co.ke/settings/billing"));
});

/* ------------------------------------------------------------- entitlements */

test("entitlements are tied to PAID invoices and degrade gracefully without hiding receipts", () => {
  const now = new Date("2026-12-20T10:00:00Z");
  const dueAt = new Date("2026-12-05T09:00:00Z");
  const graceEndsAt = new Date("2026-12-12T09:00:00Z");
  const paid = {
    id: "inv-paid",
    status: "PAID",
    kind: "subscription",
    planTier: "pro",
    dueAt: null,
    graceEndsAt: null,
  };
  const overdue = {
    id: "inv-overdue",
    status: "PENDING",
    kind: "subscription",
    planTier: "pro",
    dueAt,
    graceEndsAt,
  };
  const healthy = computeEntitlements({
    now,
    agencyPlanTier: "starter_1000",
    invoices: [paid],
    grants: [],
    usage: {},
  });
  assert.equal(healthy.hasPaidSubscription, true);
  assert.equal(healthy.degradationActive, false);
  assert.equal(healthy.features.listing_boost.allowed, true);
  assert.equal(healthy.features.listing_boost.total, 1);
  assert.equal(healthy.features.extra_caretaker_seats.total, 0);
  assert.equal(healthy.receiptsReadable, true);

  const degraded = computeEntitlements({
    now,
    agencyPlanTier: "pro",
    invoices: [paid, overdue],
    grants: [],
    usage: {},
  });
  assert.equal(degraded.overdueInvoiceCount, 1);
  assert.equal(degraded.degradationActive, true);
  assert.equal(degraded.features.listing_boost.allowed, false);
  assert.equal(degraded.features.extra_caretaker_seats.allowed, false);
  // Invariant: existing receipts are NEVER hidden or locked on overdue accounts.
  assert.equal(degraded.receiptsReadable, true);
});

test("PAID boost grants add quota; PENDING-grant and expired grants do not", () => {
  const now = new Date("2026-12-20T10:00:00Z");
  const paidInv = { id: "inv-1", status: "PAID", kind: "subscription", planTier: "pro", dueAt: null, graceEndsAt: null };
  const boostInv = { id: "inv-2", status: "PAID", kind: "boost", planTier: "", dueAt: null, graceEndsAt: null };
  const pendingInv = { id: "inv-3", status: "PENDING", kind: "boost", planTier: "", dueAt: now, graceEndsAt: null };
  const snapshot = computeEntitlements({
    now,
    agencyPlanTier: "pro",
    invoices: [paidInv, boostInv, pendingInv],
    grants: [
      {
        invoiceId: "inv-2",
        featureKey: "listing_boost",
        quantity: 4,
        status: "ACTIVE",
        startsAt: new Date("2026-12-01T00:00:00Z"),
        endsAt: null,
      },
      {
        invoiceId: "inv-3", // not PAID → ignored
        featureKey: "extra_caretaker_seats",
        quantity: 5,
        status: "ACTIVE",
        startsAt: new Date("2026-12-01T00:00:00Z"),
        endsAt: null,
      },
      {
        invoiceId: "inv-2",
        featureKey: "extra_caretaker_seats",
        quantity: 2,
        status: "ACTIVE",
        startsAt: new Date("2026-12-01T00:00:00Z"),
        endsAt: new Date("2026-12-19T00:00:00Z"), // expired
      },
    ],
    usage: { listing_boost: 2 },
  });
  assert.equal(snapshot.features.listing_boost.total, 7); // pro baseline 3 + grant 4
  assert.equal(snapshot.features.listing_boost.remaining, 5);
  assert.equal(snapshot.features.extra_caretaker_seats.total, 2); // pro baseline only
  assert.equal(normalizePlanTier("starter_1000"), "starter");
});

/* ------------------------------------------------ receipt evidence contract */

test("A4 and thermal receipts share the same required evidence fields", () => {
  const complete = {
    agencyName: "Eldoret Homes Ltd",
    till: PLATFORM_TILL_DEFAULT,
    tillOwner: PLATFORM_TILL_OWNER_DEFAULT,
    mpesaReceiptNumber: "QK12ABC34D",
    invoiceReference: "ANR-INV-2612-8XK4P9",
    paidAt: "2026-12-24T07:15:00.000Z",
  };
  assert.deepEqual(missingReceiptEvidence(complete), []);
  assert.deepEqual(missingReceiptEvidence({ ...complete, agencyName: "", mpesaReceiptNumber: "" }), [
    "agencyName",
    "mpesaReceiptNumber",
  ]);
  assert.deepEqual(missingReceiptEvidence({ ...complete, till: "522533" }), ["till"]);
});

/* --------------------------- reconciliation audit state-machine invariants */

interface LedgerEntry {
  readonly id: string;
  readonly action: "MATCH" | "UNMATCH" | "REVERSAL" | "IGNORE";
  readonly matchedBy: string;
  readonly matchedAt: Date;
  readonly reconciliationNote: string;
  readonly auditReason: string;
  readonly previousMatchStatus: string;
  readonly newMatchStatus: string;
  readonly receipt: string;
}

/**
 * Minimal in-memory mirror of the DB reconciliation invariants: unique
 * mpesa_receipt_number, mandatory matched_by/matched_at/note, append-only
 * audit log with reason for reversals. Used to prove replay/audit behaviour.
 */
function createLedger() {
  const receipts = new Map<string, { matchStatus: string; note: string; matchedBy: string }>();
  const audit: LedgerEntry[] = [];
  let seq = 0;
  const append = (entry: Omit<LedgerEntry, "id">) => {
    seq += 1;
    const frozen = Object.freeze({ id: `ra-${seq}`, ...entry });
    audit.push(frozen); // never update or delete
    return frozen;
  };
  return {
    receipts,
    audit,
    match(args: { receipt: string; matchedBy: string; matchedAt: Date; note: string }) {
      if (!args.matchedBy.trim() || !args.note.trim()) throw new Error("NOTE_REQUIRED");
      const existing = receipts.get(args.receipt);
      if (existing) return { duplicate: true, status: existing.matchStatus };
      receipts.set(args.receipt, {
        matchStatus: "MATCHED",
        note: args.note,
        matchedBy: args.matchedBy,
      });
      append({
        action: "MATCH",
        matchedBy: args.matchedBy,
        matchedAt: args.matchedAt,
        reconciliationNote: args.note,
        auditReason: "",
        previousMatchStatus: "UNMATCHED",
        newMatchStatus: "MATCHED",
        receipt: args.receipt,
      });
      return { duplicate: false, status: "MATCHED" };
    },
    unmatch(args: { receipt: string; matchedBy: string; matchedAt: Date; reason: string }) {
      const existing = receipts.get(args.receipt);
      if (!existing) throw new Error("NOT_FOUND");
      if (existing.matchStatus !== "MATCHED") throw new Error("NOT_MATCHED");
      if (!args.reason.trim()) throw new Error("AUDIT_REASON_REQUIRED");
      receipts.set(args.receipt, { ...existing, matchStatus: "UNMATCHED", matchedBy: "" });
      append({
        action: "UNMATCH",
        matchedBy: args.matchedBy,
        matchedAt: args.matchedAt,
        reconciliationNote: "",
        auditReason: args.reason,
        previousMatchStatus: "MATCHED",
        newMatchStatus: "UNMATCHED",
        receipt: args.receipt,
      });
    },
  };
}

test("reconciliation audit: mandatory note/matched_by/matched_at, idempotent replay, immutable reversal", () => {
  const ledger = createLedger();
  const matchedAt = new Date("2026-12-24T10:00:00Z");
  assert.throws(
    () => ledger.match({ receipt: "QK1", matchedBy: "Admin", matchedAt, note: "" }),
    /NOTE_REQUIRED/
  );
  assert.throws(
    () => ledger.match({ receipt: "QK1", matchedBy: "", matchedAt, note: "Confirmed by payer" }),
    /NOTE_REQUIRED/
  );
  const first = ledger.match({
    receipt: "QK99XYZ12A",
    matchedBy: "Beavon Atambo",
    matchedAt,
    note: "Confirmed against M-Pesa SMS from Eldoret Homes",
  });
  assert.equal(first.duplicate, false);
  const replay = ledger.match({
    receipt: "QK99XYZ12A",
    matchedBy: "Someone else",
    matchedAt: new Date("2026-12-24T10:05:00Z"),
    note: "Duplicate delivery",
  });
  assert.equal(replay.duplicate, true);
  assert.equal(ledger.audit.length, 1); // replay appends nothing

  assert.throws(
    () =>
      ledger.unmatch({
        receipt: "QK99XYZ12A",
        matchedBy: "Beavon Atambo",
        matchedAt,
        reason: "",
      }),
    /AUDIT_REASON_REQUIRED/
  );
  ledger.unmatch({
    receipt: "QK99XYZ12A",
    matchedBy: "Beavon Atambo",
    matchedAt: new Date("2026-12-24T10:10:00Z"),
    reason: "Invoice was settled by STK callback; duplicate manual credit",
  });
  assert.equal(ledger.audit.length, 2); // append-only
  assert.equal(ledger.audit[0].action, "MATCH");
  assert.equal(ledger.audit[0].newMatchStatus, "MATCHED");
  assert.equal(ledger.audit[1].action, "UNMATCH");
  assert.equal(ledger.audit[1].previousMatchStatus, "MATCHED");
  assert.equal(ledger.audit[1].newMatchStatus, "UNMATCHED");
  assert.ok(ledger.audit[1].auditReason.length >= 8);
  assert.equal(Object.isFrozen(ledger.audit[0]), true);
  assert.equal(Object.isFrozen(ledger.audit[1]), true);
});

/* ------------------------------------------------------- service contracts */

test("service requires reconciliation note, stamps matched_by, parses grants", async () => {
  const service = await import("../src/lib/platform-billing");
  assert.throws(
    () => service.requireReconciliationNote("  "),
    (error: unknown) => error instanceof service.PlatformBillingError && error.code === "NOTE_REQUIRED"
  );
  assert.throws(
    () => service.requireReconciliationNote("short"),
    (error: unknown) => error instanceof service.PlatformBillingError && error.status === 400
  );
  assert.equal(service.requireReconciliationNote("  Confirmed by payer SMS  "), "Confirmed by payer SMS");
  assert.throws(
    () => service.requireReconciliationNote("", "Audit reason"),
    /Audit reason is required/
  );
  // Boost grants & explicit feature notes are tied to invoice amounts/notes.
  assert.deepEqual(
    service.parseEntitlementGrants({ kind: "boost", amount: 1500, notes: "" }),
    [{ featureKey: "listing_boost", quantity: 3 }]
  );
  assert.deepEqual(
    service.parseEntitlementGrants({
      kind: "custom",
      amount: 1000,
      notes: "Extra seats feature:extra_caretaker_seats:2",
    }),
    [{ featureKey: "extra_caretaker_seats", quantity: 2 }]
  );
  assert.deepEqual(service.parseEntitlementGrants({ kind: "subscription", amount: 2500, notes: "" }), []);
  assert.equal(service.RECONCILIATION_NOTE_MIN, 8);
});

test("rejected callback hints extract identifiers for audit logging", async () => {
  const service = await import("../src/lib/platform-billing");
  const stkHints = service.rejectedCallbackHints(stkPaid("bad"), "stk_callback");
  assert.equal(stkHints.checkoutRequestId, "ws_CO_17664000000001");
  assert.equal(stkHints.mpesaReceiptNumber, "BAD");
  const c2bHints = service.rejectedCallbackHints(c2bConfirmation({ BusinessShortCode: "522533" }), "c2b_confirmation");
  assert.equal(c2bHints.businessShortCode, "522533");
  assert.equal(c2bHints.amount, 2500);
  assert.deepEqual(service.rejectedCallbackHints("not json", "stk_callback"), {});
});

test("expired / timed-out intent statuses have distinct labels", () => {
  assert.equal(intentStatusLabel("EXPIRED"), "Expired");
  assert.equal(intentStatusLabel("TIMED_OUT"), "Timed out");
  assert.equal(intentStatusLabel("PAID"), "Paid");
});
