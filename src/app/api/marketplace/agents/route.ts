import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { normalizeKenyanPhone } from "@/lib/phone";
import { sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { canonicalArea, ELDORET_AREAS } from "@/lib/marketplace/constants";
import { isUniqueViolation, newId, resolveMarketplaceActor } from "@/lib/marketplace/server";
import { normalizeTikTokHandle } from "@/lib/marketplace/tiktok";
import { marketplaceAgentDto } from "@/lib/marketplace/dto";

export const dynamic = "force-dynamic";

const schema = z.object({
  fullName: z.string().trim().min(2).max(120),
  agencyName: z.string().trim().max(120).optional().default(""),
  phone: z.string().trim().min(9).max(20),
  whatsappPhone: z.string().trim().max(20).optional().default(""),
  idOrBrsRef: z.string().trim().min(3).max(60),
  eldoretAreas: z.array(z.string().trim().max(40)).min(1).max(ELDORET_AREAS.length),
  /** TikTok username (or profile URL). Omit to leave unchanged; "" disconnects. Verified agents only. */
  tiktokHandle: z.string().trim().max(120).optional(),
});

/** GET /api/marketplace/agents — the signed-in workspace's agent profile. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin"], "view the marketplace agent profile");
    if (denied) return denied;
    const resolved = await resolveMarketplaceActor(actor);
    let stats = { total: 0, live: 0, pending: 0, taken: 0 };
    if (resolved.agent) {
      const [row] = await db
        .select({
          total: sql<number>`COUNT(*)::int`,
          live: sql<number>`COUNT(*) FILTER (WHERE moderation_status = 'live')::int`,
          pending: sql<number>`COUNT(*) FILTER (WHERE moderation_status = 'pending')::int`,
          taken: sql<number>`COUNT(*) FILTER (WHERE availability_status = 'taken')::int`,
        })
        .from(propertyListings)
        .where(eq(propertyListings.agentId, resolved.agent.id));
      if (row) stats = row;
    }
    return Response.json({ agent: resolved.agent ? marketplaceAgentDto(resolved.agent) : null, isPlatformAdmin: resolved.isPlatformAdmin, stats, areas: ELDORET_AREAS });
  });
}

/**
 * POST /api/marketplace/agents — register (or update) the agent profile.
 *
 * New profiles start `pending`. Editing a verified profile's identity fields
 * (phone / ID ref) drops it back to `pending` so Beavon re-checks it.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "register as a marketplace agent");
    if (denied) return denied;

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid agent profile" }, { status: 400 });
    }
    const data = parsed.data;
    const phone = normalizeKenyanPhone(data.phone);
    if (!phone) return Response.json({ error: "Phone must be a valid Kenyan number (07XX XXX XXX)." }, { status: 400 });
    const whatsappPhone = data.whatsappPhone ? normalizeKenyanPhone(data.whatsappPhone) : phone;
    if (!whatsappPhone) return Response.json({ error: "WhatsApp number must be a valid Kenyan number." }, { status: 400 });
    const areas = [...new Set(data.eldoretAreas.map((value) => canonicalArea(value)).filter(Boolean))] as string[];
    if (!areas.length) return Response.json({ error: "Pick at least one Eldoret estate you operate in." }, { status: 400 });

    // TikTok is a verified-agent feature: a pending agent can't connect an account
    // (and therefore can't have their TikTok posts or profile shown to tenants).
    const existing = await resolveMarketplaceActor(actor);
    let tiktokHandle: string | null | undefined;
    if (data.tiktokHandle !== undefined) {
      const handle = normalizeTikTokHandle(data.tiktokHandle);
      if (handle === null) {
        return Response.json({ error: "TikTok username must be 2–24 letters, numbers, dots or underscores.", code: "TIKTOK_HANDLE_INVALID" }, { status: 400 });
      }
      const mayConnect = existing.isPlatformAdmin || existing.agent?.verificationStatus === "verified";
      if (handle && !mayConnect) {
        return Response.json(
          { error: "Connect TikTok after Ambua Nest Realty verifies your profile.", code: "TIKTOK_REQUIRES_VERIFICATION" },
          { status: 403 }
        );
      }
      tiktokHandle = handle || null;
    }
    const values = {
      fullName: sanitizePlainLine(data.fullName, 120),
      agencyName: sanitizePlainLine(data.agencyName, 120),
      phone,
      whatsappPhone,
      idOrBrsRef: sanitizePlainLine(data.idOrBrsRef, 60),
      eldoretAreas: areas,
      ...(tiktokHandle !== undefined ? { tiktokHandle } : {}),
      updatedAt: new Date(),
    };

    try {
      if (existing.agent) {
        const identityChanged = existing.agent.phone !== phone || existing.agent.idOrBrsRef !== values.idOrBrsRef;
        const reverify = identityChanged && existing.agent.verificationStatus === "verified" && !existing.isPlatformAdmin;
        const [updated] = await db
          .update(marketplaceAgents)
          .set({
            ...values,
            ...(reverify ? { verificationStatus: "pending", verifiedBy: "", verifiedAt: null, verificationNote: "Identity details changed — re-verification required." } : {}),
          })
          .where(eq(marketplaceAgents.id, existing.agent.id))
          .returning();
        await writeAuditLog({
          agencyId: actor.agencyId,
          actorRole: actor.role,
          actorName: actor.actorName || actor.role,
          actorPortal: actor.role,
          actorScope: "",
          action: "marketplace.agent.update",
          entityType: "marketplace_agent",
          entityId: updated.id,
          summary: `Agent profile updated (${updated.verificationStatus})`,
          after: { phone, areas, reverify },
          ip: request.headers.get("x-forwarded-for") ?? "",
          userAgent: request.headers.get("user-agent") ?? "",
        });
        return Response.json({ agent: marketplaceAgentDto(updated), reverify });
      }

      const [created] = await db
        .insert(marketplaceAgents)
        .values({
          id: newId("agent"),
          agencyId: actor.agencyId,
          userId: actor.userId ?? "",
          ...values,
          // The platform owner's own workspace is verified by definition.
          ...(existing.isPlatformAdmin ? { verificationStatus: "verified", verifiedBy: "system", verifiedAt: new Date() } : {}),
        })
        .returning();
      await writeAuditLog({
        agencyId: actor.agencyId,
        actorRole: actor.role,
        actorName: actor.actorName || actor.role,
        actorPortal: actor.role,
        actorScope: "",
        action: "marketplace.agent.register",
        entityType: "marketplace_agent",
        entityId: created.id,
        summary: `Agent registered: ${created.fullName} (${created.verificationStatus})`,
        after: { phone, areas },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });
      return Response.json({ agent: marketplaceAgentDto(created) }, { status: 201 });
    } catch (error) {
      if (isUniqueViolation(error)) {
        return Response.json({ error: "That phone number is already registered to another agent. Use a different number or contact Ambua Nest Realty." }, { status: 409 });
      }
      throw error;
    }
  });
}
