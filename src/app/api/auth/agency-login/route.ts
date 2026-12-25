import { NextRequest } from "next/server";
import { z } from "zod";
import { eq, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, agencyUsers } from "@/db/schema";
import { normalizeEmail, verifyPassword } from "@/lib/agency-auth";
import { normalizeStaffRole, STAFF_ROLE_LABELS } from "@/lib/staff";
import { createSession, portalPathForRole, withSessionCookie } from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import { writeAuditLog } from "@/lib/audit";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clearRateLimitFailures,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";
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

    const failLimit = checkFailureRateLimit({
      key: "agency-login",
      identity: ip,
      limit: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!failLimit.ok) {
      await recordAuthEvent({
        event: "login_failed",
        outcome: "denied",
        detail: "Rate limited (failed agency login attempts)",
        ip,
        userAgent,
      });
      return rateLimitResponse(failLimit.retryAfterMs);
    }
    const limit = checkRateLimit({
      key: "agency-login-req",
      identity: ip,
      limit: 30,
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

    /**
     * Staff logins first: an office account created from /settings/team signs in
     * here with its own email + password and carries its own staff role.
     */
    const [staffUser] = await db
      .select()
      .from(agencyUsers)
      .where(sql`lower(${agencyUsers.email}) = ${email}`)
      .limit(1);

    if (staffUser) {
      const staffAgencyId = staffUser.agencyId;
      if (
        staffUser.status !== "active" ||
        !verifyPassword(parsed.data.password, staffUser.passwordHash)
      ) {
        recordRateLimitFailure({
          key: "agency-login",
          identity: ip,
          windowMs: 15 * 60 * 1000,
        });
        await recordAuthEvent({
          agencyId: staffAgencyId,
          role: "admin",
          event: "login_failed",
          actorName: parsed.data.email,
          outcome: "failure",
          detail:
            staffUser.status !== "active"
              ? "Suspended staff account"
              : "Staff email/password mismatch",
          ip,
          userAgent,
        });
        return Response.json(
          {
            error:
              staffUser.status !== "active"
                ? "This staff account has been suspended by the agency owner."
                : "Email or password is incorrect.",
            code:
              staffUser.status !== "active"
                ? "STAFF_SUSPENDED"
                : "INVALID_CREDENTIALS",
          },
          { status: 401, headers: { "Cache-Control": "no-store" } }
        );
      }

      const [staffAgency] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, staffAgencyId))
        .limit(1);

      if (!staffAgency) {
        return Response.json(
          { error: "This workspace no longer exists.", code: "WORKSPACE_MISSING" },
          { status: 404, headers: { "Cache-Control": "no-store" } }
        );
      }

      const staffLoaded = await loadAgencySubscription(staffAgency.id);
      const staffEvaluation = staffLoaded
        ? staffLoaded.evaluation
        : evaluateSubscription({
            subscriptionStatus: staffAgency.subscriptionStatus as SubscriptionState,
            trialEndsAt: null,
            subscriptionEndsAt: null,
            isPlatformOwner: Boolean(staffAgency.isPlatformOwner),
          });

      if (staffEvaluation.state === "suspended") {
        return Response.json(
          {
            error: "This workspace is suspended. Contact your platform administrator.",
            code: "SUBSCRIPTION_SUSPENDED",
          },
          { status: 403, headers: { "Cache-Control": "no-store" } }
        );
      }

      const staffRole = normalizeStaffRole(staffUser.role);
      const session = await createSession(
        {
          role: "admin",
          agencyId: staffAgency.id,
          actorName: staffUser.fullName,
          userId: staffUser.id,
          staffRole,
        },
        { ip, userAgent }
      );

      await db
        .update(agencyUsers)
        .set({ lastLoginAt: new Date() })
        .where(eq(agencyUsers.id, staffUser.id))
        .catch(() => undefined);

      await recordAuthEvent({
        agencyId: staffAgency.id,
        role: "admin",
        event: "login_success",
        actorName: staffUser.fullName,
        scopeLabel: `agency:${staffAgency.slug}:${staffRole}`,
        outcome: "success",
        detail: `Staff login (${STAFF_ROLE_LABELS[staffRole]})`,
        ip,
        userAgent,
      });

      await writeAuditLog({
        agencyId: staffAgency.id,
        actorRole: "admin",
        actorName: staffUser.fullName,
        actorPortal: "admin",
        actorScope: `agency:${staffAgency.slug}`,
        action: "auth.login",
        entityType: "agency_user",
        entityId: staffUser.id,
        summary: `Staff signed in as ${STAFF_ROLE_LABELS[staffRole]}`,
        ip,
        userAgent,
      });

      clearRateLimitFailures("agency-login", ip);
      return withSessionCookie(
        Response.json(
          {
            ok: true,
            staffRole,
            staffRoleLabel: STAFF_ROLE_LABELS[staffRole],
            staffName: staffUser.fullName,
            /**
             * Temporary-password hand-off: the member goes straight to
             * /settings/account to set a private password before the console.
             */
            mustChangePassword: Boolean(staffUser.mustChangePassword),
            agency: {
              id: staffAgency.id,
              name: staffAgency.name,
              slug: staffAgency.slug,
              planTier: staffAgency.planTier,
              subscriptionStatus: staffEvaluation.state,
              trialEndsAt: staffAgency.trialEndsAt,
            },
            subscription: {
              state: staffEvaluation.state,
              trialDaysRemaining: staffEvaluation.trialDaysRemaining,
              writeAllowed: staffEvaluation.writeAllowed,
              message: staffEvaluation.message,
            },
            redirectTo: staffUser.mustChangePassword
              ? "/settings/account"
              : "/dashboard",
          },
          { headers: { "Cache-Control": "no-store" } }
        ),
        session.token,
        session.session.expiresAt,
        session.refreshToken,
        session.refreshExpiresAt,
        session.session.role
      );
    }

    const [agency] = await db
      .select()
      .from(agencies)
      .where(sql`lower(${agencies.ownerEmail}) = ${email}`)
      .limit(1);

    // Same response for unknown email and wrong password — no account probing.
    if (!agency || !verifyPassword(parsed.data.password, agency.passwordHash)) {
      recordRateLimitFailure({
        key: "agency-login",
        identity: ip,
        windowMs: 15 * 60 * 1000,
      });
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
            "This workspace is suspended. Contact your platform administrator.",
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
        staffRole: "agency_owner",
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

    clearRateLimitFailures("agency-login", ip);
    return withSessionCookie(
      response,
      session.token,
      session.session.expiresAt,
      session.refreshToken,
      session.refreshExpiresAt,
      session.session.role
    );
  });
}

/** GET — cheap session check used by the sign-in page. */
export async function GET() {
  return Response.json(
    { ok: true, portal: portalPathForRole("admin") },
    { headers: { "Cache-Control": "no-store" } }
  );
}
