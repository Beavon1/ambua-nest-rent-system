import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { normalizeEmail, verifyPassword } from "@/lib/agency-auth";
import { createSession, portalPathForRole, withSessionCookie } from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import { writeAuditLog } from "@/lib/audit";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import {
  evaluateSubscription,
  loadAgencySubscription,
  type SubscriptionState,
} from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const loginSchema = z.object({
  email: z.string().trim().min(3, "Enter your email address").max(150),
  password: z.string().min(1, "Enter your password").max(200),
});

/**
 * POST /api/auth/agency-login — email + password sign-in for agency owners.
 *
 * Portal roles (caretaker/landlord/tenant) keep using access codes; this route
 * only issues an `admin` workspace session. Suspended workspaces may still sign
 * in (so they can see the notice and export their data) — every write is then
 * refused by `requireWriteAccess`.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const ip = clientIpFromRequest(request);
    const userAgent = request.headers.get("user-agent") ?? "";

    const limit = checkRateLimit({
      key: "agency-login",
      identity: ip,
      limit: 8,
      windowMs: 5 * 60 * 1000,
    });
    if (!limit.ok) {
      await recordAuthEvent({
        event: "login_failed",
        outcome: "denied",
        detail: "Rate limited (agency login)",
        ip,
        userAgent,
      });
      return rateLimitResponse(limit.retryAfterMs);
    }

    const body = await request.json().catch(() => null);
    const parsed = loginSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Enter your email and password.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const email = normalizeEmail(parsed.data.email);
    const [agency] = await db
      .select()
      .from(agencies)
      .where(sql`lower(${agencies.ownerEmail}) = ${email}`)
      .limit(1);

    // Same response for unknown email and wrong password — no account probing.
    if (!agency || !verifyPassword(parsed.data.password, agency.passwordHash)) {
      await recordAuthEvent({
        agencyId: agency?.id ?? "",
        role: "admin",
        event: "login_failed",
        actorName: parsed.data.email,
        outcome: "failure",
        detail: "Agency email/password mismatch",
        ip,
        userAgent,
      });
      return Response.json(
        {
          error: "Email or password is incorrect.",
          code: "INVALID_CREDENTIALS",
        },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    const loaded = await loadAgencySubscription(agency.id);
    const evaluation = loaded
      ? loaded.evaluation
      : evaluateSubscription({
          subscriptionStatus: agency.subscriptionStatus as SubscriptionState,
          trialEndsAt: null,
          subscriptionEndsAt: null,
          isPlatformOwner: Boolean(agency.isPlatformOwner),
        });

    if (evaluation.state === "suspended") {
      await recordAuthEvent({
        agencyId: agency.id,
        role: "admin",
        event: "session_denied",
        actorName: agency.ownerName,
        outcome: "denied",
        detail: "Suspended workspace",
        ip,
        userAgent,
      });
      return Response.json(
        {
          error:
            "This workspace is suspended. Contact Ambua Nest Realty (+254 722 712 935).",
          code: "SUBSCRIPTION_SUSPENDED",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const session = await createSession(
      {
        role: "admin",
        agencyId: agency.id,
        actorName: agency.ownerName || agency.name,
      },
      { ip, userAgent }
    );

    await recordAuthEvent({
      agencyId: agency.id,
      role: "admin",
      event: "login_success",
      actorName: agency.ownerName || agency.name,
      scopeLabel: `agency:${agency.slug}`,
      outcome: "success",
      detail: "Agency email/password login",
      ip,
      userAgent,
    });

    await writeAuditLog({
      agencyId: agency.id,
      actorRole: "admin",
      actorName: agency.ownerName || agency.name,
      actorPortal: "admin",
      actorScope: `agency:${agency.slug}`,
      action: "auth.login",
      entityType: "agency",
      entityId: agency.id,
      summary: "Agency owner signed in",
      ip,
      userAgent,
    });

    const response = Response.json(
      {
        ok: true,
        agency: {
          id: agency.id,
          name: agency.name,
          slug: agency.slug,
          planTier: agency.planTier,
          subscriptionStatus: evaluation.state,
          trialEndsAt: agency.trialEndsAt,
        },
        subscription: {
          state: evaluation.state,
          trialDaysRemaining: evaluation.trialDaysRemaining,
          writeAllowed: evaluation.writeAllowed,
          message: evaluation.message,
        },
        redirectTo: "/dashboard",
      },
      { headers: { "Cache-Control": "no-store" } }
    );

    return withSessionCookie(response, session.token, session.session.expiresAt);
  });
}

/** GET — cheap session check used by the sign-in page. */
export async function GET() {
  return Response.json(
    { ok: true, portal: portalPathForRole("admin") },
    { headers: { "Cache-Control": "no-store" } }
  );
}
