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
import { normalizeTikTokHandle } from "@/lib/marketplace/tiktok";
import { resolveScoutAgentForActor, rotateScoutAccessCode, scoutAgentDto } from "@/lib/marketplace/scout-server";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  action: z.literal("rotate_access_code").optional(),
  fullName: z.string().trim().min(2).max(120).optional(),
  callPhone: z.string().trim().max(30).optional(),
  phone: z.string().trim().max(30).optional(),
  whatsappPhone: z.string().trim().max(30).optional(),
  primaryCounty: z.string().trim().max(80).optional(),
  primaryCity: z.string().trim().max(80).optional(),
  city: z.string().trim().max(80).optional(),
  estates: z.array(z.string().trim().max(40)).min(1).max(30).optional(),
  operatingEstates: z.array(z.string().trim().max(40)).min(1).max(30).optional(),
  tiktokHandle: z.string().trim().max(120).optional(),
});

async function profilePayload(agentId: string) {
  const [stats] = await db
    .select({
      total: sql<number>`COUNT(*)::int`,
      live: sql<number>`COUNT(*) FILTER (WHERE moderation_status = 'live')::int`,
      pending: sql<number>`COUNT(*) FILTER (WHERE moderation_status = 'pending')::int`,
      flagged: sql<number>`COUNT(*) FILTER (WHERE audit_status = 'flagged_review')::int`,
      blocked: sql<number>`COUNT(*) FILTER (WHERE audit_status = 'blocked')::int`,
    })
    .from(propertyListings)
    .where(eq(propertyListings.agentId, agentId));
  return stats ?? { total: 0, live: 0, pending: 0, flagged: 0, blocked: 0 };
}

/** GET /api/scout/profile — only the signed-in scout's own profile. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["scout_only"], "view the Scout profile");
    if (denied) return denied;
    const agent = await resolveScoutAgentForActor(actor);
    if (!agent) return Response.json({ error: "Scout profile not found.", code: "SCOUT_NOT_FOUND" }, { status: 404 });
    return Response.json({ agent: scoutAgentDto(agent), stats: await profilePayload(agent.id), areas: ELDORET_AREAS });
  });
}

/** PATCH /api/scout/profile — self-service profile and TikTok handle. */
export async function PATCH(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["scout_only"], "edit the Scout profile");
    if (denied) return denied;
    if (body && typeof body === "object" && ("trustedBypass" in body || "accountType" in body || "verificationStatus" in body)) {
      return Response.json({ error: "Only Ambua Nest Realty admins can change verification or trusted bypass.", code: "SCOUT_PRIVILEGE_ESCALATION" }, { status: 403 });
    }
    const agent = await resolveScoutAgentForActor(actor);
    if (!agent) return Response.json({ error: "Scout profile not found.", code: "SCOUT_NOT_FOUND" }, { status: 404 });
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid profile" }, { status: 400 });
    const data = parsed.data;

    if (data.action === "rotate_access_code") {
      const accessCode = await rotateScoutAccessCode(agent.id);
      return Response.json({ ok: true, accessCode, message: "A new sign-in code was generated. Save it now; it will not be shown again." });
    }

    const values: Partial<typeof marketplaceAgents.$inferInsert> = { updatedAt: new Date() };
    let reverify = false;
    if (data.fullName !== undefined) values.fullName = sanitizePlainLine(data.fullName, 120);
    const rawPhone = data.callPhone || data.phone;
    if (rawPhone !== undefined) {
      const phone = normalizeKenyanPhone(rawPhone);
      if (!phone) return Response.json({ error: "Enter a valid Kenyan call phone number.", code: "PHONE_INVALID" }, { status: 400 });
      values.phone = phone;
      reverify ||= agent.phone !== phone;
    }
    if (data.whatsappPhone !== undefined) {
      const phone = normalizeKenyanPhone(data.whatsappPhone);
      if (!phone) return Response.json({ error: "Enter a valid Kenyan WhatsApp number.", code: "WHATSAPP_INVALID" }, { status: 400 });
      values.whatsappPhone = phone;
    }
    if (data.primaryCounty !== undefined) values.primaryCounty = sanitizePlainLine(data.primaryCounty, 80) || "Uasin Gishu";
    const city = data.city || data.primaryCity;
    if (city !== undefined) values.primaryCity = sanitizePlainLine(city, 80) || "Eldoret";
    const rawEstates = data.operatingEstates || data.estates;
    if (rawEstates !== undefined) {
      const estates = [...new Set(rawEstates.map((value) => canonicalArea(value) || sanitizePlainLine(value, 40)).filter(Boolean))];
      if (!estates.length) return Response.json({ error: "Choose at least one operating estate.", code: "ESTATES_REQUIRED" }, { status: 400 });
      values.operatingEstates = estates;
      values.eldoretAreas = estates.map((estate) => canonicalArea(estate)).filter(Boolean);
    }
    if (data.tiktokHandle !== undefined) {
      const handle = normalizeTikTokHandle(data.tiktokHandle);
      if (!handle) return Response.json({ error: "Enter a valid TikTok handle.", code: "TIKTOK_HANDLE_INVALID" }, { status: 400 });
      values.tiktokHandle = handle;
      reverify ||= agent.tiktokHandle !== handle;
    }
    if (reverify && agent.verificationStatus === "verified") {
      values.verificationStatus = "pending";
      values.verifiedBy = "";
      values.verifiedAt = null;
      // Trust is an admin-only decision. Leave trusted_bypass unchanged here;
      // it is inactive while verification is pending and only AdminQueue can
      // grant or revoke it.
      values.verificationNote = "Identity or TikTok handle changed — re-verification required. Trusted bypass remains admin-controlled.";
    }

    const [updatedAgent] = await db.update(marketplaceAgents).set(values).where(eq(marketplaceAgents.id, agent.id)).returning();
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "scout.profile.update",
      entityType: "marketplace_agent",
      entityId: agent.id,
      summary: `Scout profile updated (${updatedAgent.verificationStatus})`,
      before: { phone: agent.phone, whatsappPhone: agent.whatsappPhone, tiktokHandle: agent.tiktokHandle },
      after: { phone: updatedAgent.phone, whatsappPhone: updatedAgent.whatsappPhone, tiktokHandle: updatedAgent.tiktokHandle, reverify },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ agent: scoutAgentDto(updatedAgent), reverify });
  });
}

/** POST alias for clients that use the marketplace profile convention. */
export { PATCH as POST };
