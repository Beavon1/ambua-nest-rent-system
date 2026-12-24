import { maskPii } from "@/lib/platform-billing-security";
import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { applyBillingRateLimit } from "@/lib/platform-billing-rate-limit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import {
  PlatformBillingError,
  createAgencyInvoice,
  listAgencyInvoices,
  platformBillingPublicConfig,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * Platform billing invoices.
 *
 * GET  /api/payments/invoices[?agencyId=&status=]
 *   Agency admin → own invoices. Platform owner → any agency (`agencyId`
 *   optional = all), each row with its latest payment intent.
 *
 * POST /api/payments/invoices
 *   Platform owner → create any invoice (subscription/boost/custom) for any
 *   agency, with an optional amount override.
 *   Agency admin → self-service subscription invoice for the session agency
 *   at the server-side plan price; the client amount is ignored and
 *   boost/custom invoices cannot be self-minted.
 */
const createSchema = z.object({
  agencyId: z.string().trim().max(80).optional().default(""),
  kind: z.enum(["subscription", "boost", "custom"]).default("subscription"),
  planTier: z.enum(["starter", "pro", "unlimited"]).optional().default("starter"),
  months: z.number().int().min(1).max(12).optional().default(1),
  amount: z.coerce.number().nonnegative().optional(),
  description: z.string().trim().max(300).optional().default(""),
  billingPeriod: z.string().trim().max(20).optional().default(""),
  dueAt: z.string().trim().max(40).optional().default(""),
  notes: z.string().trim().max(500).optional().default(""),
});

function invoiceDto(row: {
  id: string;
  reference: string;
  agencyId: string;
  kind: string;
  description: string;
  planTier: string;
  months: number;
  billingPeriod: string;
  amount: number;
  currency: string;
  status: string;
  dueAt: Date | null;
  paidAt: Date | null;
  receiptNumber: string;
  mpesaReceiptNumber: string;
}) {
  return {
    id: row.id,
    reference: row.reference,
    agencyId: row.agencyId,
    kind: row.kind,
    description: row.description,
    planTier: row.planTier,
    months: row.months,
    billingPeriod: row.billingPeriod,
    amount: row.amount,
    currency: row.currency,
    status: row.status,
    dueAt: row.dueAt?.toISOString() ?? "",
    paidAt: row.paidAt?.toISOString() ?? "",
    receiptNumber: row.receiptNumber,
    mpesaReceiptNumber: row.mpesaReceiptNumber,
  };
}

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "view platform billing invoices");
    if (roleErr) return roleErr;
    const limited = applyBillingRateLimit({
      bucket: "platform-invoices-read",
      ip: clientIpFromRequest(request),
      scope: actor.agencyId,
      limit: 120,
    });
    if (limited) return limited;

    const isOwner = (await requirePlatformOwner(actor)) === null;
    const agencyParam = request.nextUrl.searchParams.get("agencyId") ?? "";
    const statusParam = request.nextUrl.searchParams.get("status") ?? "";

    const agencyId = isOwner ? agencyParam || null : actor.agencyId;

    const data = await withDatabaseReady(async () => {
      const rows = await listAgencyInvoices({ agencyId, status: statusParam });
      const [ownAgency] = isOwner
        ? []
        : await db
            .select({ ownerPhone: agencies.ownerPhone, name: agencies.name })
            .from(agencies)
            .where(eq(agencies.id, actor.agencyId))
            .limit(1);
      return { rows, ownAgency };
    });

    const config = platformBillingPublicConfig();
    return Response.json(
      {
        invoices: data.rows.map((row) => ({
          ...invoiceDto(row.invoice),
          latestIntent: row.latestIntent
            ? {
                reference: row.latestIntent.reference,
                status: row.latestIntent.status,
                method: row.latestIntent.method,
                checkoutRequestId: row.latestIntent.checkoutRequestId,
                phone: row.latestIntent.phone,
                expiresAt: row.latestIntent.expiresAt?.toISOString() ?? "",
                paidAt: row.latestIntent.paidAt?.toISOString() ?? "",
                createdAt: row.latestIntent.createdAt.toISOString(),
              }
            : null,
        })),
        till: config.till,
        tillOwner: config.tillOwner,
        stkConfigured: config.configured,
        stkProblems: config.configured ? [] : config.problems,
        agencyPhone: data.ownAgency?.ownerPhone ?? "",
        isPlatformOwner: isOwner,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/payments/invoices] Error:", maskPii(error instanceof Error ? error.message : String(error)));
    return Response.json(
      { error: "Failed to load billing invoices", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "create a platform billing invoice");
    if (roleErr) return roleErr;
    const limited = applyBillingRateLimit({
      bucket: "platform-invoices-write",
      ip: clientIpFromRequest(request),
      scope: actor.agencyId,
      limit: 30,
    });
    if (limited) return limited;

    const parsed = createSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid invoice", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const isOwner = (await requirePlatformOwner(actor)) === null;
    if (!isOwner && parsed.data.kind !== "subscription") {
      return Response.json(
        {
          error: "Boost and custom invoices are issued by Ambua Nest Realty. You can self-serve a subscription invoice here.",
          code: "FORBIDDEN_KIND",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const dueAt = parsed.data.dueAt
      ? new Date(parsed.data.dueAt)
      : undefined;
    if (dueAt && Number.isNaN(dueAt.getTime())) {
      return Response.json(
        { error: "Due date is invalid.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const invoice = await withDatabaseReady(() =>
      createAgencyInvoice({
        agencyId: isOwner ? parsed.data.agencyId || actor.agencyId : actor.agencyId,
        kind: parsed.data.kind,
        description: parsed.data.description,
        planTier: parsed.data.planTier,
        months: parsed.data.months,
        // Only the platform owner may name a price; agencies pay list price.
        amount: isOwner ? parsed.data.amount : undefined,
        billingPeriod: parsed.data.billingPeriod,
        dueAt,
        notes: parsed.data.notes,
        createdByName: actor.actorName || (isOwner ? "Platform owner" : "Agency admin"),
      })
    );

    const config = platformBillingPublicConfig();
    return Response.json(
      {
        ok: true,
        invoice: invoiceDto(invoice),
        till: config.till,
        tillOwner: config.tillOwner,
        stkConfigured: config.configured,
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    if (error instanceof PlatformBillingError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error("[POST /api/payments/invoices] Error:", maskPii(error instanceof Error ? error.message : String(error)));
    return Response.json(
      { error: "Failed to create the invoice", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
