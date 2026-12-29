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
import { hashScoutPassword } from "@/lib/marketplace/scout-auth";
import { issueScoutActivation, SCOUT_DESK_PHONE } from "@/lib/marketplace/scout-activation";
import { appBaseUrl } from "@/lib/app-url";
import { primaryAgencyForScout, scoutAgentDto } from "@/lib/marketplace/scout-server";
import { notifyAdminsOfNewScout } from "@/lib/notifications/dispatch";

export const dynamic = "force-dynamic";

/** Post-commit admin push — detached so a slow FCM call never delays the reply. */
function safelyNotifyAdminsOfScout(scout: { fullName: string; phone?: string | null; agencyName?: string | null; areas?: readonly string[] | null }): void {
  void notifyAdminsOfNewScout(scout).catch(() => undefined);
}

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

      // Mint the first one-time activation link (hash stored, 24h expiry). The
      // raw link is deliberately NOT returned: this endpoint is public, and the
      // desk hands the link to the scout out-of-band from the admin console.
      await issueScoutActivation({ agent, baseUrl: appBaseUrl(request) });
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
        summary: `Scout registered: ${agent.fullName} (${agent.verificationStatus}); activation link issued (awaiting desk delivery)`,
        after: { county: agent.primaryCounty, city: agent.primaryCity, estates: agent.operatingEstates, tiktokHandle: agent.tiktokHandle },
        ip,
        userAgent: request.headers.get("user-agent") ?? "",
      });

      // Post-commit admin alert (FCM push to Beavon) — best-effort, never
      // fails the registration.
      safelyNotifyAdminsOfScout({
        fullName: agent.fullName,
        phone: agent.phone,
        agencyName: agent.agencyName,
        areas: agent.operatingEstates,
      });

      return Response.json(
        {
          ok: true,
          agent: scoutAgentDto(updatedAgent ?? agent),
          activationRequired: true,
          deskPhone: SCOUT_DESK_PHONE,
          redirect: "/scout/login",
          message: `Your profile is created. Ambua Nest Realty will send your one-time activation link. For help, call ${SCOUT_DESK_PHONE}.`,
        },
        { status: 201, headers: { "Cache-Control": "no-store" } }
      );
    } catch (error) {
      if (isUniqueViolation(error)) {
        return Response.json({ error: "That phone number or scout identity is already registered.", code: "SCOUT_ALREADY_REGISTERED" }, { status: 409 });
      }
      throw error;
    }
  });
}
