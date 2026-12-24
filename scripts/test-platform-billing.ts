/**
 * Platform billing core tests — `npm run test:platform-billing`.
 * Pure logic only (no database): references, Daraja payload parsing, money
 * comparison and the webhook IP/token guards.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import {
  PLATFORM_TILL_DEFAULT,
  amountsEqual,
  coversAmount,
  darajaTransTimeToDate,
  generateInvoiceReference,
  generatePaymentReference,
  generateReceiptNumber,
  ipMatchesAllowlist,
  normalizeReceiptNumber,
  normalizeReference,
  parseC2bBody,
  parseStkCallbackBody,
  timingSafeStringEqual,
} from "../src/lib/platform-billing-core";

test("platform Till defaults to 9597373", () => {
  assert.equal(PLATFORM_TILL_DEFAULT, "9597373");
});

test("payment reference is exactly 12 chars (Daraja AccountReference-safe)", () => {
  const ref = generatePaymentReference(new Date("2026-12-24T00:00:00Z"));
  assert.equal(ref.length, 12);
  assert.match(ref, /^ANB\d{4}[A-Z2-9]+$/);
});

test("invoice and receipt references carry their prefixes", () => {
  assert.match(generateInvoiceReference(), /^ANR-INV-\d{4}-[A-Z2-9]{6}$/);
  assert.match(generateReceiptNumber(), /^ANR-RCT-\d{4}-[A-Z2-9]{6}$/);
});

test("references normalise dashes/spaces/case for BillRef matching", () => {
  assert.equal(normalizeReference("ANR-INV-2612-8XK4P9"), "ANRINV26128XK4P9");
  assert.equal(normalizeReference(" anb2612k7x9q "), "ANB2612K7X9Q");
  assert.equal(
    normalizeReference("ANB2612K7X9Q"),
    normalizeReference("ANB-2612-K7X9Q")
  );
});

test("receipt numbers normalise case and whitespace", () => {
  assert.equal(normalizeReceiptNumber(" qk12 abc34d "), "QK12ABC34D");
});

test("money comparisons tolerate a cent, nothing more", () => {
  assert.equal(amountsEqual(2500, 2500.01), true);
  assert.equal(amountsEqual(2500, 2500.02), false);
  assert.equal(coversAmount(2500, 2500), true);
  assert.equal(coversAmount(2500, 2600), true);
  assert.equal(coversAmount(2500, 2499.99), true);
  assert.equal(coversAmount(2500, 2400), false);
});

test("Daraja TransTime parses as East Africa Time", () => {
  const date = darajaTransTimeToDate("20261224103000");
  assert.ok(date);
  // 10:30 EAT == 07:30 UTC.
  assert.equal(date.toISOString(), "2026-12-24T07:30:00.000Z");
  assert.equal(darajaTransTimeToDate("not-a-date"), null);
  assert.equal(darajaTransTimeToDate("20261301120000"), null);
});

test("STK callback payload parses metadata on success", () => {
  const parsed = parseStkCallbackBody({
    Body: {
      stkCallback: {
        MerchantRequestID: "m1",
        CheckoutRequestID: "ws_CO_123",
        ResultCode: 0,
        ResultDesc: "ok",
        CallbackMetadata: {
          Item: [
            { Name: "Amount", Value: 2500 },
            { Name: "MpesaReceiptNumber", Value: "qk12abc34d" },
            { Name: "PhoneNumber", Value: 254712345678 },
          ],
        },
      },
    },
  });
  assert.equal(parsed.checkoutRequestId, "ws_CO_123");
  assert.equal(parsed.resultCode, "0");
  assert.equal(parsed.mpesaReceiptNumber, "QK12ABC34D");
  assert.equal(parsed.amount, 2500);
  assert.equal(parsed.phone, "254712345678");
});

test("STK failure payload carries no receipt or amount", () => {
  const parsed = parseStkCallbackBody({
    Body: {
      stkCallback: {
        CheckoutRequestID: "ws_CO_9",
        ResultCode: 1032,
        ResultDesc: "cancelled",
      },
    },
  });
  assert.equal(parsed.resultCode, "1032");
  assert.equal(parsed.mpesaReceiptNumber, "");
  assert.equal(parsed.amount, 0);
});

test("C2B payload parses amount, BillRef and sender", () => {
  const parsed = parseC2bBody({
    TransID: "qk99xyz12a",
    TransTime: "20261224101500",
    TransAmount: "1,000.00",
    BusinessShortCode: "9597373",
    BillRefNumber: "ANB2612K7X9Q",
    MSISDN: "254722712935",
    FirstName: "Beavon",
    LastName: "Atambo",
  });
  assert.equal(parsed.transId, "QK99XYZ12A");
  assert.equal(parsed.amount, 1000);
  assert.equal(parsed.billRefNumber, "ANB2612K7X9Q");
  assert.equal(parsed.senderName, "Beavon Atambo");
  assert.equal(parsed.transTime?.toISOString(), "2026-12-24T07:15:00.000Z");
});

test("IP allowlist: empty allows all; CIDR and exact match work", () => {
  assert.equal(ipMatchesAllowlist("203.0.113.9", []), true);
  assert.equal(ipMatchesAllowlist("196.201.0.5", ["196.201.0.0/16"]), true);
  assert.equal(ipMatchesAllowlist("196.202.0.5", ["196.201.0.0/16"]), false);
  assert.equal(ipMatchesAllowlist("203.0.113.9", ["203.0.113.9"]), true);
  assert.equal(ipMatchesAllowlist("::ffff:203.0.113.9", ["203.0.113.9"]), true);
  assert.equal(ipMatchesAllowlist("", ["203.0.113.9"]), false);
});

test("timing-safe token comparison handles length differences", () => {
  assert.equal(timingSafeStringEqual("s3cret-token", "s3cret-token"), true);
  assert.equal(timingSafeStringEqual("s3cret-token", "s3cret-tokex"), false);
  assert.equal(timingSafeStringEqual("short", "a-much-longer-token"), false);
});
