import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencyInvoices } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { applyBillingRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import { forbiddenClientPaymentFields, maskPii } from "@/lib/platform-billing-security";
import {
  PlatformBillingError,
  initiatePlatformStkPush,
  platformBillingPublicConfig,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * POST /api/payments/stk-push — pay a platform invoice by STK Push to Till 9597373.
 *
 * Agency-admin session only, and only for the session agency's own invoices
 * (the platform owner uses the invoice/reconciliation screens instead).
 * The amount and the Till are fixed server-side from the invoice row; the
 * client supplies just the invoice and the payer's phone. Send an
 * `Idempotency-Key` header (or `idempotencyKey` body field) to make retries
 * replay the same intent instead of prompting twice.
 *
 * Deliberately NOT subscription-guarded: an agency on an expired trial must
 * be able to pay the invoice that cures it.
 */
const bodySchema = z.object({
  invoiceId: z.string().trim().max(80).optional().default(""),
  invoiceReference: z.string().trim().max(80).optional().default(""),
  phone: z.string().trim().min(1, "Enter the phone number to prompt").max(40),
  idempotencyKey: z.string().trim().max(120).optional().default(""),
});

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "pay a platform invoice");
    if (roleErr) return roleErr;

    // Amount, currency and destination are STRICTLY server-side from
    // `agency_invoices` / config. Reject tampered payloads explicitly.
    const forbidden = forbiddenClientPaymentFields(body);
    if (forbidden.length > 0) {
      return Response.json(
        {
          error: `Client-supplied payment fields are not accepted: ${forbidden.join(", ")}`,
          code: "CLIENT_AMOUNT_REJECTED",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const limited = applyBillingRateLimit({
      bucket: "platform-stk-push",
      ip: clientIpFromRequest(request),
      scope: actor.agencyId,
      limit: 20,
      windowMs: 60 * 1000,
    });
    if (limited) return limited;

    const parsed = bodySchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid payment request", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const idempotencyKey =
      parsed.data.idempotencyKey || request.headers.get("idempotency-key") || "";

    const invoiceId = await withDatabaseReady(async () => {
      if (parsed.data.invoiceId) return parsed.data.invoiceId;
      if (!parsed.data.invoiceReference) return "";
      const [invoice] = await db
        .select({ id: agencyInvoices.id })
        .from(agencyInvoices)
        .where(
          and(
            eq(agencyInvoices.agencyId, actor.agencyId),
            eq(
              agencyInvoices.reference,
              parsed.data.invoiceReference.trim().toUpperCase()
            )
          )
        )
        .limit(1);
      return invoice?.id ?? "";
    });

    if (!invoiceId) {
      return Response.json(
        { error: "Choose an invoice to pay.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const result = await withDatabaseReady(() =>
      initiatePlatformStkPush({
        agencyId: actor.agencyId,
        invoiceId,
        phone: parsed.data.phone,
        idempotencyKey,
        actorName: actor.actorName || "Agency admin",
      }).catch((error) => {
        if (error instanceof PlatformBillingError) throw error;
        throw error;
      })
    );

    const config = platformBillingPublicConfig();
    const httpStatus = result.ok
      ? result.code === "CREATED" || result.code === "MANUAL_FALLBACK"
        ? 201
        : 200
      : result.code === "PROVIDER_ERROR"
        ? 502
        : result.code === "BILLING_PAUSED"
          ? 423
          : result.code === "NOT_PAYABLE"
            ? 409
            : 400;

    return Response.json(
      {
        ok: result.ok,
        code: result.code,
        error: result.ok ? undefined : result.error,
        fallbackMode: result.fallbackMode,
        reference: result.intent?.reference ?? "",
        checkoutRequestId: result.intent?.checkoutRequestId ?? "",
        status: result.intent?.status ?? "",
        amount: result.intent?.amount ?? result.invoice?.amount ?? 0,
        currency: result.intent?.currency ?? "KES",
        expiresAt: result.intent?.expiresAt?.toISOString() ?? "",
        // Public Till details only — never Daraja credentials.
        till: config.till,
        tillOwner: config.tillOwner,
        stkConfigured: config.configured,
        stkProblems: config.configured ? [] : config.problems,
        invoice: result.invoice
          ? {
              id: result.invoice.id,
              reference: result.invoice.reference,
              kind: result.invoice.kind,
              description: result.invoice.description,
              amount: result.invoice.amount,
              status: result.invoice.status,
            }
          : null,
      },
      { status: httpStatus, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof PlatformBillingError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error(
      "[POST /api/payments/stk-push] Error:",
      maskPii(error instanceof Error ? error.message : String(error))
    );
    return Response.json(
      { error: "Failed to start the payment", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
