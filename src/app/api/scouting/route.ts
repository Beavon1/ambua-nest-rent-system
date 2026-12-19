import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { computeScoutingFees } from "@/lib/scouting";
import { writeAuditLog } from "@/lib/audit";
import { formatKES } from "@/lib/format";

import { requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const quoteSchema = z.object({
  propertyKind: z.enum([
    "bedsitter",
    "one_bedroom",
    "two_bedroom",
    "bungalow",
    "shop",
    "office",
  ]),
  monthlyRent: z.coerce.number().min(0).max(1_000_000),
  sizeSqFt: z.coerce.number().min(0).max(500_000).optional().default(0),
  viewings: z.coerce.number().int().min(1).max(20).optional().default(1),
  withCommitment: z.boolean().optional().default(false),
  zone: z.string().trim().max(80).optional().default(""),
  scoutName: z.string().trim().max(120).optional().default(""),
  prospectName: z.string().trim().max(120).optional().default(""),
});

/**
 * POST /api/scouting — viewing-fee / shop-commission quote.
 *
 * Rules: KSh 1,200 viewing under KSh 5,000 rent, KSh 1,500 at or above it,
 * 50% of one month's rent for shops under 3,000 sq ft, plus an optional
 * commitment fee. Every quote is written to the audit trail with the zone and
 * scout so accountability survives the WhatsApp conversation.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(
      actor,
      ["admin", "caretaker"],
      "quote scouting and viewing fees"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;
    const parsed = quoteSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid scouting request" },
        { status: 400 }
      );
    }

    const quote = computeScoutingFees(parsed.data);

    await writeAuditLog({
      agencyId: actor.agencyId,
      actorRole: actor.role,
      actorName: actor.actorName || actor.role,
      actorPortal: actor.role,
      actorScope: parsed.data.zone ? `zone:${parsed.data.zone}` : "",
      action: "scouting.quote",
      entityType: "scouting_quote",
      entityId: `quote-${Date.now()}`,
      summary: `${parsed.data.propertyKind} @ ${formatKES(parsed.data.monthlyRent)} — payable ${formatKES(quote.payableNow)} (${parsed.data.zone || "no zone"})`,
      after: { ...quote, zone: parsed.data.zone, prospect: parsed.data.prospectName },
      metadata: { scoutName: parsed.data.scoutName },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json({
      ok: true,
      quote,
      zone: parsed.data.zone,
      scoutName: parsed.data.scoutName,
      prospectName: parsed.data.prospectName,
      summary: [
        `Viewing fee: ${formatKES(quote.viewingFee)} × ${quote.viewings}`,
        quote.commitmentFee > 0 ? `Commitment: ${formatKES(quote.commitmentFee)}` : "",
        quote.shopCommission > 0 ? `Shop commission: ${formatKES(quote.shopCommission)}` : "",
        `Payable now: ${formatKES(quote.payableNow)}`,
      ]
        .filter(Boolean)
        .join(" · "),
    });
  });
}
