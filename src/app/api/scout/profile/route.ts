import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, isNull, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { authSessions, marketplaceAgents, propertyListings, registrationVerifications } from "@/db/schema";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { normalizeKenyanPhone } from "@/lib/phone";
import { sanitizePlainLine } from "@/lib/sanitize";
import { writeAuditLog } from "@/lib/audit";
import { canonicalArea, ELDORET_AREAS } from "@/lib/marketplace/constants";
import { normalizeTikTokHandle } from "@/lib/marketplace/tiktok";
import { resolveScoutAgentForActor, scoutAgentDto } from "@/lib/marketplace/scout-server";
import {
  issueScoutVerification,
  publicScoutDelivery,
  ScoutVerificationRateLimitError,
} from "@/lib/marketplace/scout-auth";
import { rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const patchSchema = z.object({
  // The legacy action name is accepted by old clients, but it now sends a
  // phone-confirmed password recovery code instead of revealing an access code.
  action: z.enum(["rotate_access_code", "request_password_reset"]).optional(),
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
    if (body && typeof body === "object" && [
      "trustedBypass",
      "accountType",
      "verificationStatus",
      "passwordHash",
      "phoneVerifiedAt",
      "registrationCodeHash",
      "registrationCodeExpiresAt",
      "registrationCodeConsumedAt",
    ].some((key) => key in body)) {
      return Response.json({ error: "Only Ambua Nest Realty admins can change verification, trust or authentication fields.", code: "SCOUT_PRIVILEGE_ESCALATION" }, { status: 403 });
    }
    const agent = await resolveScoutAgentForActor(actor);
    if (!agent) return Response.json({ error: "Scout profile not found.", code: "SCOUT_NOT_FOUND" }, { status: 404 });
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid profile" }, { status: 422 });
    const data = parsed.data;

    if (data.action) {
      try {
        const purpose = agent.verificationStatus === "verified" && !agent.passwordHash
          ? "set_password"
          : "password_reset";
        const issued = await issueScoutVerification({ agent, purpose });
        return Response.json({
          ok: true,
          delivery: publicScoutDelivery(issued.delivery),
          message: issued.alreadyIssued
            ? "A recovery code was already sent to your SMS and WhatsApp."
            : "A one-time password recovery code was sent to your SMS and WhatsApp.",
        });
      } catch (error) {
        if (error instanceof ScoutVerificationRateLimitError) return rateLimitResponse(error.retryAfterMs);
        throw error;
      }
    }

    const now = new Date();
    const values: Partial<typeof marketplaceAgents.$inferInsert> = { updatedAt: now };
    let reverify = false;
    let phoneChanged = false;
    if (data.fullName !== undefined) values.fullName = sanitizePlainLine(data.fullName, 120);
    const rawPhone = data.callPhone || data.phone;
    if (rawPhone !== undefined) {
      const phone = normalizeKenyanPhone(rawPhone);
      if (!phone) return Response.json({ error: "Enter a valid Kenyan call phone number.", code: "PHONE_INVALID" }, { status: 422 });
      values.phone = phone;
      phoneChanged = agent.phone !== phone;
      reverify ||= phoneChanged;
      if (phoneChanged) {
        // A new number must be confirmed before it can be used for sign-in.
        values.phoneVerifiedAt = null;
        values.registrationCodeHash = "";
        values.registrationCodeExpiresAt = null;
        values.registrationCodeConsumedAt = null;
      }
    }
    if (data.whatsappPhone !== undefined) {
      const phone = normalizeKenyanPhone(data.whatsappPhone);
      if (!phone) return Response.json({ error: "Enter a valid Kenyan WhatsApp number.", code: "WHATSAPP_INVALID" }, { status: 422 });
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

    const updatedAgent = await db.transaction(async (tx) => {
      const [updated] = await tx
        .update(marketplaceAgents)
        .set(values)
        .where(eq(marketplaceAgents.id, agent.id))
        .returning();
      if (phoneChanged) {
        // A code sent to the old number must never authenticate the new one.
        // Invalidate every outstanding purpose in the same transaction as the
        // phone change, then issue a fresh registration code below.
        await tx
          .update(registrationVerifications)
          .set({ consumedAt: now, expiresAt: now, updatedAt: now })
          .where(
            and(
              eq(registrationVerifications.agentId, agent.id),
              isNull(registrationVerifications.consumedAt)
            )
          );
        // Do not let a session issued for the old phone continue after the
        // identity change. Other portal roles and other Scouts are untouched.
        await tx
          .update(authSessions)
          .set({ revokedAt: sql`NOW()::text` })
          .where(
            and(
              eq(authSessions.role, "scout_only"),
              eq(authSessions.agencyId, agent.agencyId),
              eq(authSessions.userId, agent.id),
              eq(authSessions.revokedAt, "")
            )
          );
      }
      return updated;
    });
    if (!updatedAgent) {
      return Response.json({ error: "Scout profile not found.", code: "SCOUT_NOT_FOUND" }, { status: 404 });
    }

    let delivery: ReturnType<typeof publicScoutDelivery> | undefined;
    const shouldIssuePhoneCode =
      updatedAgent.verificationStatus !== "suspended" &&
      !updatedAgent.phoneVerifiedAt &&
      (phoneChanged || updatedAgent.verificationStatus !== "verified");
    if (shouldIssuePhoneCode) {
      try {
        const issued = await issueScoutVerification({
          agent: updatedAgent,
          purpose: "registration",
          idempotencyKey: `registration:${updatedAgent.id}:${updatedAgent.phone}`,
        });
        delivery = publicScoutDelivery(issued.delivery);
      } catch (error) {
        if (error instanceof ScoutVerificationRateLimitError) return rateLimitResponse(error.retryAfterMs);
        throw error;
      }
    }
    const [finalAgent] = await db
      .select()
      .from(marketplaceAgents)
      .where(eq(marketplaceAgents.id, agent.id))
      .limit(1);
    const safeAgent = finalAgent ?? updatedAgent;
    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "scout.profile.update",
      entityType: "marketplace_agent",
      entityId: agent.id,
      summary: `Scout profile updated (${safeAgent.verificationStatus})`,
      before: { phone: agent.phone, whatsappPhone: agent.whatsappPhone, tiktokHandle: agent.tiktokHandle },
      after: { phone: safeAgent.phone, whatsappPhone: safeAgent.whatsappPhone, tiktokHandle: safeAgent.tiktokHandle, reverify, phoneVerificationRequired: !safeAgent.phoneVerifiedAt },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({
      agent: scoutAgentDto(safeAgent),
      reverify,
      phoneVerificationRequired: !safeAgent.phoneVerifiedAt,
      delivery,
      message: delivery
        ? "Check SMS and WhatsApp for the new one-time phone verification code."
        : !safeAgent.phoneVerifiedAt
          ? "Confirm your phone with a recovery code before signing in again."
          : "Profile saved.",
    });
  });
}

/** POST alias for clients that use the marketplace profile convention. */
export { PATCH as POST };
