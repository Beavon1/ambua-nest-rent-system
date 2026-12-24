#!/usr/bin/env node
/**
 * Ambua Nest Realty — platform-billing M-Pesa simulator (local/sandbox only).
 *
 * Posts realistic Daraja payloads to the platform billing webhooks so the
 * whole Till 9597373 reconciliation loop can be exercised without Safaricom:
 *
 *   node scripts/simulate-platform-mpesa.mjs stk-paid \
 *     --checkout-id ws_CO_... --receipt QK12ABC34D --amount 2500 --phone 254712345678
 *   node scripts/simulate-platform-mpesa.mjs stk-failed --checkout-id ws_CO_...
 *   node scripts/simulate-platform-mpesa.mjs c2b \
 *     --bill-ref ANB2612K7X9Q --amount 2500 --phone 254712345678
 *   node scripts/simulate-platform-mpesa.mjs c2b-unmatched \
 *     --amount 777 --phone 254700000000
 *   node scripts/simulate-platform-mpesa.mjs duplicate \
 *     --bill-ref ANB2612K7X9Q --amount 2500 --phone 254712345678 --receipt QK12ABC34D
 *
 * Flags: --base-url (default $APP_URL or http://localhost:3000),
 *        --token (default $MPESA_CALLBACK_TOKEN, appended as ?token=),
 *        --till (default 9597373), --name (default "SIMULATOR PAYER").
 * `duplicate` sends the same C2B confirmation twice; the second must answer
 * duplicate:true and the invoice must be credited exactly once.
 *
 * Typical loop: create an invoice (portal/super-admin) → STK Push in the
 * agency checkout to learn the CheckoutRequestID → run `stk-paid` with it →
 * watch the status endpoint / receipt flip to PAID.
 */
import crypto from "node:crypto";

const args = process.argv.slice(2);
const scenario = args[0];
const flags = {};
for (let i = 1; i < args.length; i += 2) {
  const key = args[i];
  const value = args[i + 1];
  if (key?.startsWith("--") && value && !value.startsWith("--")) {
    flags[key.slice(2)] = value;
    i += 0;
  } else if (key?.startsWith("--")) {
    flags[key.slice(2)] = "true";
  }
}

const baseUrl = (flags["base-url"] || process.env.APP_URL || "http://localhost:3000").replace(/\/+$/, "");
const token = flags.token || process.env.MPESA_CALLBACK_TOKEN || "";
const till = flags.till || "9597373";
const phone = (flags.phone || "254712345678").replace(/[^+\d]/g, "");
const amount = Number(flags.amount || 2500);
const receipt =
  flags.receipt ||
  `SIM${crypto.randomBytes(4).toString("hex").toUpperCase()}`.slice(0, 14);
const checkoutId = flags["checkout-id"] || "";
const billRef = flags["bill-ref"] || "";
const senderName = flags.name || "SIMULATOR PAYER";

function urlFor(path) {
  const url = `${baseUrl}${path}`;
  return token ? `${url}?token=${encodeURIComponent(token)}` : url;
}

async function post(path, payload, label) {
  const res = await fetch(urlFor(path), {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(payload),
  });
  const text = await res.text();
  console.log(`\n[${label}] POST ${path} → HTTP ${res.status}`);
  console.log(text);
  try {
    return JSON.parse(text);
  } catch {
    return {};
  }
}

function stkPayload(resultCode, withMetadata) {
  const payload = {
    Body: {
      stkCallback: {
        MerchantRequestID: "29115-34620561-1",
        CheckoutRequestID: checkoutId,
        ResultCode: resultCode,
        ResultDesc:
          resultCode === 0
            ? "The service request is processed successfully."
            : "Request cancelled by user",
      },
    },
  };
  if (withMetadata) {
    payload.Body.stkCallback.CallbackMetadata = {
      Item: [
        { Name: "Amount", Value: amount },
        { Name: "MpesaReceiptNumber", Value: receipt },
        { Name: "TransactionDate", Value: Date.now() },
        { Name: "PhoneNumber", Value: Number(phone.replace("+", "")) },
      ],
    };
  }
  return payload;
}

function c2bPayload() {
  const now = new Date(Date.now() + 3 * 60 * 60 * 1000);
  const pad = (n) => String(n).padStart(2, "0");
  const transTime = `${now.getUTCFullYear()}${pad(now.getUTCMonth() + 1)}${pad(now.getUTCDate())}${pad(now.getUTCHours())}${pad(now.getUTCMinutes())}${pad(now.getUTCSeconds())}`;
  const [first = "SIMULATOR", ...rest] = senderName.split(" ");
  return {
    TransactionType: "Till Number",
    TransID: receipt,
    TransTime: transTime,
    TransAmount: amount.toFixed(2),
    BusinessShortCode: till,
    BillRefNumber: billRef,
    MSISDN: phone,
    FirstName: first,
    LastName: rest.join(" "),
  };
}

async function main() {
  if (!["stk-paid", "stk-failed", "c2b", "c2b-unmatched", "validation", "duplicate"].includes(scenario)) {
    console.error(
      "Usage: node scripts/simulate-platform-mpesa.mjs <stk-paid|stk-failed|c2b|c2b-unmatched|validation|duplicate> [--checkout-id …] [--bill-ref …] [--amount …] [--phone …] [--receipt …] [--base-url …] [--token …]"
    );
    process.exit(2);
  }
  console.log(`Base URL: ${baseUrl} · Till ${till} · Receipt ${receipt}`);

  if (scenario === "validation") {
    await post("/api/webhooks/mpesa/c2b-validation", c2bPayload(), "C2B validation");
    return;
  }

  if (scenario === "stk-paid" || scenario === "stk-failed") {
    if (!checkoutId) {
      console.error("stk scenarios need --checkout-id (from POST /api/payments/stk-push).");
      process.exit(2);
    }
    const paid = scenario === "stk-paid";
    await post(
      "/api/webhooks/mpesa/stk-callback",
      stkPayload(paid ? 0 : 1032, paid),
      paid ? "STK paid callback" : "STK cancelled callback"
    );
    if (paid) {
      await post(
        "/api/webhooks/mpesa/stk-callback",
        stkPayload(0, true),
        "STK paid callback (retry — must dedupe)"
      );
    }
    return;
  }

  if (scenario === "c2b" || scenario === "duplicate") {
    if (!billRef) {
      console.error(`${scenario} needs --bill-ref <payment reference> (or use c2b-unmatched).`);
      process.exit(2);
    }
    await post("/api/webhooks/mpesa/c2b-validation", c2bPayload(), "C2B validation");
    await post("/api/webhooks/mpesa/c2b-confirmation", c2bPayload(), "C2B confirmation");
    if (scenario === "duplicate") {
      await post(
        "/api/webhooks/mpesa/c2b-confirmation",
        c2bPayload(),
        "C2B confirmation retry (must dedupe)"
      );
    }
    return;
  }

  // c2b-unmatched: no BillRef → should land in the admin reconciliation queue.
  await post("/api/webhooks/mpesa/c2b-confirmation", c2bPayload(), "C2B confirmation (unmatched)");
}

main().catch((error) => {
  console.error("Simulator failed:", error);
  process.exit(1);
});
