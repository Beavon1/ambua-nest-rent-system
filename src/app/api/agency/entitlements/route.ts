import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { resolveActorContext, requireRoles } from "@/lib/rbac";
import {
  PlatformBillingError,
  consumeAgencyFeature,
  getAgencyEntitlements,
} from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

const useSchema = z.object({
  feature: z.enum(["listing_boost", "extra_caretaker_seats"]),
  note: z.string().trim().max(300).optional().default(""),
});

/**
 * GET  /api/agency/entitlements — current feature entitlements for the session
 *      agency (derived from `agency_invoices.status = 'PAID'` + grace period).
 *      `receiptsReadable: true` always, even when degraded.
 * POST /api/agency/entitlements — consume one unit of a gated feature.
 *      Returns HTTP 402 `ENTITLEMENT_REQUIRED` on overdue/degraded accounts.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "view agency entitlements");
    if (roleErr) return roleErr;
    const snapshot = await withDatabaseReady(() => getAgencyEntitlements(actor.agencyId));
    if (!snapshot) {
      return Response.json(
        { error: "Agency not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    return Response.json({ ok: true, entitlements: snapshot }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/agency/entitlements] Error:", error);
    return Response.json(
      { error: "Failed to load entitlements", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const roleErr = requireRoles(actor, ["admin"], "use a gated agency feature");
    if (roleErr) return roleErr;
    const body = await request.json().catch(() => null);
    const parsed = useSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid feature", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const result = await withDatabaseReady(() =>
      consumeAgencyFeature({
        agencyId: actor.agencyId,
        featureKey: parsed.data.feature,
        actorName: actor.actorName || "Agency admin",
        note: parsed.data.note,
      })
    );
    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    if (error instanceof PlatformBillingError) {
      return Response.json(
        { error: error.message, code: error.code },
        { status: error.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    console.error("[POST /api/agency/entitlements] Error:", error);
    return Response.json(
      { error: "Failed to use the feature", code: "SERVER_ERROR" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
