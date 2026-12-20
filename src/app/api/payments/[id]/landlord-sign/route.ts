import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  forbiddenResponse,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import { signReceiptAsLandlord } from "@/lib/receipt-signing";

export const dynamic = "force-dynamic";

/**
 * Stage-3 landlord sign-off on an approved receipt.
 *
 * Optional per agency: when a landlord has saved a signature (landlord portal →
 * Signature & stamp), the approved receipt can carry their own signature and
 * custom stamp (`BENOM ENTERPRISES`) beside the managing agent's. The snapshot is
 * written onto the payment, so the receipt keeps the signature that signed it.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin"], "sign a receipt as the landlord");
    if (roleErr) return roleErr;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    if (!staffCan(actor, "approve_records")) {
      return forbiddenResponse(
        "Only the agency owner or office manager can record a landlord sign-off."
      );
    }

    const body = (await request.json().catch(() => ({}))) as {
      signedByName?: unknown;
    };
    const signedByName =
      typeof body.signedByName === "string" ? body.signedByName.trim().slice(0, 120) : "";

    const { id } = await params;
    const result = await withDatabaseReady(() =>
      signReceiptAsLandlord({
        agencyId: actor.agencyId,
        paymentId: id,
        signedByName,
      })
    );

    if (!result.ok) {
      return Response.json(
        { error: result.error, code: result.code },
        { status: result.code === "NOT_FOUND" ? 404 : 409 }
      );
    }

    return Response.json({ ok: true, signedAt: result.signedAt });
  } catch (error) {
    console.error("[POST /api/payments/:id/landlord-sign] Error:", error);
    return Response.json({ error: "Failed to record the landlord sign-off" }, { status: 500 });
  }
}
