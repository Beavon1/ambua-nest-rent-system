import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents } from "@/db/schema";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { writeAuditLog } from "@/lib/audit";
import { canonicalArea } from "@/lib/marketplace/constants";
import { isUniqueViolation, newId } from "@/lib/marketplace/server";
import {
  parseScoutRegistration,
  scoutPasswordSchema,
} from "@/lib/marketplace/scout-registration";
import {
  hashScoutPassword,
  issueScoutVerification,
  publicScoutDelivery,
  ScoutVerificationRateLimitError,
} from "@/lib/marketplace/scout-auth";
import { primaryAgencyForScout, scoutAgentDto } from "@/lib/marketplace/scout-server";

export const dynamic = "force-dynamic";

/** POST /api/scout/register — public, rate-limited scout onboarding. */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({ key: "scout-register", limit: 10, windowMs: 10 * 60 * 1000, identity: ip });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => undefined);
    if (body === undefined || body === null || typeof body !== "object" || Array.isArray(body)) {
      return Response.json(
        { error: "Send the registration form as a JSON object.", code: "INVALID_JSON" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }
    const parsed = parseScoutRegistration(body);
    if (!parsed.success) {
      // 422: the JSON was well-formed but the values failed validation. The UI
      // shows `error` verbatim, so the message names the field to fix.
      return Response.json(
        { error: parsed.error, code: parsed.code ?? "INVALID_INPUT" },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }
    const data = parsed.data;
    const password = scoutPasswordSchema.safeParse(data.password);
    if (!password.success) {
      return Response.json(
        { error: password.error.issues[0]?.message ?? "Choose a valid password.", code: "PASSWORD_INVALID" },
        { status: 422, headers: { "Cache-Control": "no-store" } }
      );
    }
    const [existing] = await db.select({ id: marketplaceAgents.id }).from(marketplaceAgents).where(eq(marketplaceAgents.phone, data.callPhone)).limit(1);
    if (existing) {
      return Response.json(
        { error: "That phone number is already registered. Use Scout sign-in or contact Ambua Nest Realty.", code: "SCOUT_ALREADY_REGISTERED" },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    const agencyId = await primaryAgencyForScout();
    const id = newId("agent");
    const knownEstates = data.estates.map((estate) => canonicalArea(estate)).filter(Boolean);
    try {
      const [agent] = await db
        .insert(marketplaceAgents)
        .values({
          id,
          agencyId,
          // Public scouts do not have an agency_users login. The marketplace id
          // is a unique scoped identity and avoids the legacy blank-user unique index.
          userId: id,
          fullName: data.fullName,
          agencyName: "",
          phone: data.callPhone,
          whatsappPhone: data.whatsappPhone,
          idOrBrsRef: "",
          eldoretAreas: knownEstates,
          tiktokHandle: data.tiktokHandle,
          accountType: "scout_only",
          verificationStatus: "pending",
          trustedBypass: false,
          allowedSecondaryHandles: [],
          primaryCounty: data.primaryCounty,
          primaryCity: data.primaryCity,
          operatingEstates: data.estates,
          approvedListingsCount: 0,
          scoutTermsAcceptedAt: data.termsAcceptedAt,
          // The old access-code flow is no longer used for new accounts.
          scoutAccessCodeHash: "",
          passwordHash: hashScoutPassword(password.data),
          phoneVerifiedAt: null,
          registrationCodeHash: "",
          registrationCodeExpiresAt: null,
          registrationCodeConsumedAt: null,
          updatedAt: new Date(),
        })
        .returning();

      // One code is generated here, hashed, and handed to both delivery
      // channels. It is deliberately absent from the HTTP response.
      const issued = await issueScoutVerification({
        agent,
        purpose: "registration",
        idempotencyKey: `registration:${agent.id}`,
      });
      const [updatedAgent] = await db
        .select()
        .from(marketplaceAgents)
        .where(eq(marketplaceAgents.id, agent.id))
        .limit(1);

      await writeAuditLog({
        agencyId,
        actorRole: "scout_only",
        actorName: agent.fullName,
        actorPortal: "scout",
        actorScope: `scout:${agent.id}`,
        action: "scout.registration",
        entityType: "marketplace_agent",
        entityId: agent.id,
        summary: `Scout registered: ${agent.fullName} (${agent.verificationStatus}); phone verification required`,
        after: { county: agent.primaryCounty, city: agent.primaryCity, estates: agent.operatingEstates, tiktokHandle: agent.tiktokHandle },
        ip,
        userAgent: request.headers.get("user-agent") ?? "",
      });

      const delivery = publicScoutDelivery(issued.delivery);
      const deliveryFailed = delivery.sms !== "sent" || delivery.whatsapp !== "sent";
      return Response.json(
        {
          ok: true,
          agent: scoutAgentDto(updatedAgent ?? agent),
          verificationRequired: true,
          delivery,
          redirect: "/scout/verify",
          message: deliveryFailed
            ? "Your profile was created, but code delivery was not confirmed on both channels. Use Send a new code on the verification screen or contact Ambua Nest Realty support."
            : "Check both SMS and WhatsApp for your one-time code, then enter it to verify your phone.",
        },
        { status: 201, headers: { "Cache-Control": "no-store" } }
      );
    } catch (error) {
      if (error instanceof ScoutVerificationRateLimitError) {
        return rateLimitResponse(error.retryAfterMs);
      }
      if (isUniqueViolation(error)) {
        return Response.json({ error: "That phone number or scout identity is already registered.", code: "SCOUT_ALREADY_REGISTERED" }, { status: 409 });
      }
      throw error;
    }
  });
}
