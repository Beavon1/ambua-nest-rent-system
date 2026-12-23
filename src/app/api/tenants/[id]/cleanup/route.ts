import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireLedgerAdmin } from "@/lib/payment-route-guard";
import { resolveActorContext } from "@/lib/rbac";
import { sanitizePlainLine } from "@/lib/sanitize";
import { cleanupUnit, previewUnitCleanup } from "@/lib/unit-registry";
import { loadUnitInScope } from "@/lib/unit-route-guard";

export const dynamic = "force-dynamic";

/** GET /api/tenants/[id]/cleanup — what removing this duplicate unit involves. */
export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requireLedgerAdmin(actor, "merge or delete duplicate units");
    if (denied) return denied;
    const scope = await loadUnitInScope(actor, id, "review this unit");
    if ("response" in scope) return scope.response;
    return Response.json(await previewUnitCleanup(scope.unit), {
      headers: { "Cache-Control": "no-store" },
    });
  });
}

const cleanupSchema = z.object({
  reason: z.string().trim().min(5, "Give a short reason for the audit trail.").max(300),
  payments: z
    .array(
      z.object({
        paymentId: z.string().trim().min(1).max(80),
        action: z.enum(["reassign", "void"]),
        toTenantId: z.string().trim().max(80).optional().default(""),
      })
    )
    .max(500)
    .optional()
    .default([]),
});

/**
 * POST /api/tenants/[id]/cleanup — merge / delete a duplicate unit. Every live
 * payment on it must be reassigned or voided in the same request.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  const { id } = await params;
  const body = await request.json().catch(() => ({}));
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request, body);
    const denied = await requireLedgerAdmin(actor, "merge or delete duplicate units");
    if (denied) return denied;
    const parsed = cleanupSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message, code: "INVALID_INPUT" },
        { status: 400 }
      );
    }
    const scope = await loadUnitInScope(actor, id, "remove this unit");
    if ("response" in scope) return scope.response;

    const result = await cleanupUnit({
      agencyId: actor.agencyId,
      unitId: id,
      resolutions: parsed.data.payments,
      reason: sanitizePlainLine(parsed.data.reason, 300),
      actor,
    });
    if (!result.ok) {
      return Response.json(
        { error: result.error, code: result.code, payments: result.payments ?? [] },
        { status: result.status }
      );
    }
    return Response.json(result);
  });
}
