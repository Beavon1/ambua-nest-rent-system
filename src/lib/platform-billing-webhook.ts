/**
 * Shared hardened request pipeline for the three platform-billing Daraja
 * webhooks (STK callback, C2B validation, C2B confirmation).
 *
 * Every request — accepted OR rejected — produces an append-only
 * `mpesa_callbacks` row containing the exact raw body, its SHA-256 digest,
 * HTTPS status, caller IP hash and `verification_status`. Rejected requests
 * return early and can NEVER invoke settlement or mutate `agency_invoices`.
 */
import { maskPii } from "./platform-billing-security";
import type { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  logMpesaCallback,
  logRejectedCallback,
  rejectedCallbackHints,
  verifyPlatformCallback,
  type CallbackGuard,
} from "./platform-billing";
import {
  rawBodyHash,
  rawBodyTooLarge,
  validateC2bWebhookPayload,
  validateStkWebhookPayload,
  type VerificationStatus,
  type WebhookKind,
  type WebhookPayloadCheck,
} from "./platform-billing-guard";
import type { ParsedC2bPayload, ParsedStkCallback } from "./platform-billing-core";

export type WebhookAccepted<T> = {
  rejected: false;
  guard: CallbackGuard;
  rawBody: string;
  callbackId: string;
  parsed: T;
  hints: WebhookPayloadCheck<T>["hints"];
};

export type WebhookRejected = {
  rejected: true;
  guard: CallbackGuard;
  response: Response;
};

export async function preparePlatformWebhook<T>(
  kind: WebhookKind,
  request: NextRequest,
  validate: (rawBody: string) => WebhookPayloadCheck<T>,
  rejectResponse: (status: number, code: string, message: string) => Response
): Promise<WebhookAccepted<T> | WebhookRejected> {
  const rawBody = await request.text();
  const guard = verifyPlatformCallback(request);
  const hints = rejectedCallbackHints(rawBody, kind);

  const reject = async (
    status: number,
    verificationStatus: VerificationStatus,
    code: string,
    reason: string,
    extraHints: Record<string, unknown> = {}
  ): Promise<WebhookRejected> => {
    await logRejectedCallback({
      kind,
      guard,
      status: verificationStatus,
      reason,
      rawBody,
      hints: { ...hints, ...extraHints },
    });
    return { rejected: true, guard, response: rejectResponse(status, code, reason) };
  };

  if (!guard.ok) {
    return reject(
      guard.status,
      guard.verificationStatus,
      "UNAUTHORIZED_CALLBACK",
      guard.rejectionReason
    );
  }
  if (rawBodyTooLarge(rawBody)) {
    return reject(413, "body_too_large", "BODY_TOO_LARGE", "Webhook payload exceeds the 32KB limit");
  }
  const check = validate(rawBody);
  if (!check.ok || !check.parsed) {
    return reject(400, check.status, "INVALID_CALLBACK_PAYLOAD", check.reason, check.hints);
  }

  // Log before acting on the payload. A bookkeeping outage must not drop real
  // money or block the customer's prompt; Safaricom retries remain dedup-safe.
  let callbackId = "";
  try {
    const logged = await withDatabaseReady(() =>
      logMpesaCallback({
        kind,
        tokenValid: guard.tokenValid,
        ipHash: guard.ipHash,
        rawPayload: rawBody,
        rejected: false,
        verificationStatus: "verified",
        httpsValid: guard.httpsValid,
        requestMethod: request.method,
        rawBodySha256: rawBodyHash(rawBody),
        schemaValid: true,
        ...(check.hints.checkoutRequestId ? { checkoutRequestId: check.hints.checkoutRequestId } : {}),
        ...(check.hints.merchantRequestId ? { merchantRequestId: check.hints.merchantRequestId } : {}),
        ...(check.hints.mpesaReceiptNumber ? { mpesaReceiptNumber: check.hints.mpesaReceiptNumber } : {}),
        ...(check.hints.billRefNumber ? { billRefNumber: check.hints.billRefNumber } : {}),
        ...(check.hints.phone ? { phone: check.hints.phone } : {}),
        ...(check.hints.businessShortCode ? { businessShortCode: check.hints.businessShortCode } : {}),
        ...(check.hints.resultCode ? { resultCode: check.hints.resultCode } : {}),
        ...(check.hints.resultDesc ? { resultDesc: check.hints.resultDesc } : {}),
        ...(typeof check.hints.amount === "number" ? { amount: check.hints.amount } : {}),
      })
    );
    callbackId = logged.id;
  } catch (error) {
    console.error(`[platform-billing] Failed to log accepted ${kind}:`, maskPii(error instanceof Error ? error.message : String(error)));
  }
  return {
    rejected: false,
    guard,
    rawBody,
    callbackId,
    parsed: check.parsed,
    hints: check.hints,
  };
}

/** STK callback entry (strict metadata invariants). */
export function prepareStkWebhook(request: NextRequest) {
  return preparePlatformWebhook<ParsedStkCallback>(
    "stk_callback",
    request,
    validateStkWebhookPayload,
    (status, code, error) =>
      Response.json({ ok: false, error, code }, { status, headers: { "Cache-Control": "no-store" } })
  );
}

/** C2B validation entry (strict schema, no money recorded). */
export function prepareC2bValidationWebhook(request: NextRequest) {
  return preparePlatformWebhook<ParsedC2bPayload>(
    "c2b_validation",
    request,
    (body) => validateC2bWebhookPayload(body),
    (status, code, error) =>
      Response.json(
        { ResultCode: 1, ResultDesc: error, ok: false, code },
        { status, headers: { "Cache-Control": "no-store" } }
      )
  );
}

/** C2B confirmation entry (strict schema + Till check). */
export function prepareC2bConfirmationWebhook(request: NextRequest) {
  return preparePlatformWebhook<ParsedC2bPayload>(
    "c2b_confirmation",
    request,
    (body) => validateC2bWebhookPayload(body),
    (status, code, error) =>
      Response.json(
        { ResultCode: 1, ResultDesc: error, ok: false, code },
        { status, headers: { "Cache-Control": "no-store" } }
      )
  );
}
