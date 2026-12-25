import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, isNull, or, sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies, agencyInvites } from "@/db/schema";
import {
  addDaysIso,
  agencyIdForNewRegistration,
  hashPassword,
  isValidEmail,
  normalizeEmail,
  slugifyAgencyName,
} from "@/lib/agency-auth";
import { createSession, withSessionCookie } from "@/lib/session";
import { writeAuditLog } from "@/lib/audit";
import { recordAuthEvent } from "@/lib/auth-audit";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

/** Optional but recommended for absolute invite links in the UI. */
function appBaseUrl(request: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = request.headers.get("x-forwarded-proto") ?? "http";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  return host ? `${proto}://${host}` : "";
}

/**
 * GET /api/onboarding/agency?invite_token=…
 *
 * Public preview of an invite so the signup form can greet the prospect by the
 * name the super admin typed in. Never reveals anything beyond the invite the
 * caller already holds.
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const ip = clientIpFromRequest(request);
    const failGate = checkFailureRateLimit({
      key: "onboarding-invite",
      identity: ip,
      limit: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!failGate.ok) return rateLimitResponse(failGate.retryAfterMs);
    const reqGate = checkRateLimit({
      key: "onboarding-invite-req",
      identity: ip,
      limit: 60,
      windowMs: 60 * 1000,
    });
    if (!reqGate.ok) return rateLimitResponse(reqGate.retryAfterMs);

    const token = (new URL(request.url).searchParams.get("invite_token") ?? "").trim();
    if (!token) {
      return Response.json(
        { valid: false, reason: "no_token" },
        { status: 200, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [invite] = await db
      .select()
      .from(agencyInvites)
      .where(eq(agencyInvites.inviteToken, token))
      .limit(1);

    if (!invite) {
      recordRateLimitFailure({
        key: "onboarding-invite",
        identity: ip,
        windowMs: 15 * 60 * 1000,
      });
      return Response.json(
        { valid: false, reason: "not_found" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (invite.revokedAt) {
      return Response.json(
        { valid: false, reason: "revoked" },
        { status: 410, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (invite.usedByAgencyId) {
      return Response.json(
        { valid: false, reason: "used" },
        { status: 410, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (invite.expiresAt && invite.expiresAt.getTime() <= Date.now()) {
      return Response.json(
        { valid: false, reason: "expired" },
        { status: 410, headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(
      {
        valid: true,
        invitedAgencyName: invite.invitedAgencyName,
        invitedPhone: invite.invitedPhone,
        invitedEmail: invite.invitedEmail,
        trialDays: invite.trialDays,
        expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : "",
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

const signupSchema = z.object({
  agencyName: z.string().trim().min(2, "Enter your agency name").max(150),
  ownerName: z.string().trim().min(2, "Enter the owner's full name").max(150),
  ownerPhone: z
    .string()
    .trim()
    .min(9, "Enter a valid phone number")
    .max(30, "Phone number is too long"),
  ownerEmail: z.string().trim().max(150).optional().default(""),
  password: z
    .string()
    .min(8, "Password must be at least 8 characters")
    .max(200, "Password is too long"),
  defaultPaybillBusinessNo: z
    .string()
    .trim()
    .max(50, "Paybill number is too long")
    .optional()
    .default(""),
  businessRegNo: z.string().trim().max(50).optional().default(""),
  kraPin: z.string().trim().max(30).optional().default(""),
  inviteToken: z.string().trim().max(128).optional().default(""),
  /** Self-serve `/signup` sets this: an email is mandatory there. */
  requireEmail: z.boolean().optional().default(false),
});

/**
 * POST /api/onboarding/agency — open self-signup, 30-day free trial.
 *
 * Creates the workspace, signs it in with an HTTP-only session cookie and
 * writes the audit trail. A valid invite token shortens nothing and widens
 * nothing: it only honours the invite's `trialDays` (default 30) and marks the
 * invite as used by the new agency.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const ip = clientIpFromRequest(request);
    const userAgent = request.headers.get("user-agent") ?? "";

    const limit = checkRateLimit({
      key: "agency-signup",
      identity: ip,
      limit: 5,
      windowMs: 60 * 60 * 1000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const body = await request.json().catch(() => null);
    const parsed = signupSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the details you entered.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const input = parsed.data;
    const email = normalizeEmail(input.ownerEmail);

    if (input.requireEmail && !email) {
      return Response.json(
        { error: "Enter your agency email address.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    if (email && !isValidEmail(email)) {
      return Response.json(
        { error: "Enter a valid email address, or leave it blank.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    // A workspace without an email can still be created, but only one such
    // workspace may exist per phone number — otherwise logins are ambiguous.
    const clash = email
      ? await db
          .select({ id: agencies.id })
          .from(agencies)
          .where(sql`lower(${agencies.ownerEmail}) = ${email}`)
          .limit(1)
      : await db
          .select({ id: agencies.id })
          .from(agencies)
          .where(
            and(
              or(eq(agencies.ownerPhone, input.ownerPhone), eq(agencies.phone, input.ownerPhone)),
              eq(agencies.ownerEmail, "")
            )
          )
          .limit(1);

    if (clash.length > 0) {
      return Response.json(
        {
          error:
            "An account with those details already exists. Sign in instead, or use another email address.",
          code: "ACCOUNT_EXISTS",
        },
        { status: 409, headers: { "Cache-Control": "no-store" } }
      );
    }

    // ---- Invite (optional) ------------------------------------------------
    let trialDays = 30;
    let invite: typeof agencyInvites.$inferSelect | null = null;

    const inviteToken = (input.inviteToken ?? "").trim();
    if (inviteToken) {
      const [found] = await db
        .select()
        .from(agencyInvites)
        .where(eq(agencyInvites.inviteToken, inviteToken))
        .limit(1);
      if (!found) {
        return Response.json(
          { error: "This invite link is not valid.", code: "INVITE_INVALID" },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }
      if (
        found.revokedAt ||
        found.usedByAgencyId ||
        (found.expiresAt && found.expiresAt.getTime() <= Date.now())
      ) {
        return Response.json(
          {
            error: "This invite link has already been used or has expired.",
            code: "INVITE_EXPIRED",
          },
          { status: 410, headers: { "Cache-Control": "no-store" } }
        );
      }
      invite = found;
      trialDays = Math.min(Math.max(found.trialDays || 30, 1), 365);
    }

    // ---- Unique slug ------------------------------------------------------
    const baseSlug = slugifyAgencyName(input.agencyName);
    let slug = baseSlug;
    for (let attempt = 0; attempt < 25; attempt += 1) {
      const [taken] = await db
        .select({ id: agencies.id })
        .from(agencies)
        .where(eq(agencies.slug, slug))
        .limit(1);
      if (!taken) break;
      slug = `${baseSlug}-${Math.random().toString(36).slice(2, 6)}`;
    }

    const now = new Date();
    const agencyId = agencyIdForNewRegistration(slug);
    const trialEndsAt = addDaysIso(now, trialDays);

    await db.insert(agencies).values({
      id: agencyId,
      slug,
      name: input.agencyName,
      displayName: input.agencyName,
      defaultCommissionRate: 5,
      currency: "KES",
      phone: input.ownerPhone,
      secondaryPhone: "",
      email: email,
      address: "",
      // The rent Paybill captured at signup becomes the agency default so
      // receipts and reminders work from day one; water Paybills stay per-plot.
      paybillNumber: input.defaultPaybillBusinessNo,
      accountPrefix: "",
      paybillNotes: "",
      receiptThankYouNote:
        "Thank you for your payment. We appreciate you as a valued tenant.",
      logoUrl: "",
      stampImageUrl: "",
      stampTitle: input.agencyName.toUpperCase().slice(0, 80),
      stampSubtitle: "OFFICIAL",
      stampFooter: "",
      stampColor: "#065f46",
      stampBorderStyle: "double",
      agentSignatureName: input.ownerName,
      agentSignatureTitle: "Managing Director",
      agentSignatureUrl: "",
      planTier: "trial",
      subscriptionStatus: "trialing",
      trialStartedAt: now.toISOString(),
      trialEndsAt,
      monthlyPlanPrice: 0,
      showPoweredBy: true,
      isPrimary: false,
      ownerName: input.ownerName,
      ownerPhone: input.ownerPhone,
      ownerEmail: email,
      passwordHash: hashPassword(input.password),
      isPlatformOwner: false,
      subscriptionEndsAt: null,
      maxUnitsLimit: 100,
      defaultPaybillBusinessNo: input.defaultPaybillBusinessNo,
      defaultPaybillAccountNo: "",
      whatsappMode: "shared_platform",
      businessRegNo: input.businessRegNo,
      kraPin: input.kraPin,
      contactEmail: email,
      registeredAddress: "",
      accountingYearEnd: "12-31",
      createdAt: now,
      updatedAt: now,
    });

    if (invite) {
      await db
        .update(agencyInvites)
        .set({ usedByAgencyId: agencyId, usedAt: now })
        .where(and(eq(agencyInvites.id, invite.id), isNull(agencyInvites.usedAt)));
    }

    const session = await createSession(
      {
        role: "admin",
        agencyId,
        actorName: input.ownerName,
        staffRole: "agency_owner",
      },
      { ip, userAgent }
    );

    await recordAuthEvent({
      agencyId,
      role: "admin",
      event: "login_success",
      actorName: input.ownerName,
      scopeLabel: `trial:${trialDays}d`,
      outcome: "success",
      detail: invite ? "Agency self-signup via invite" : "Agency self-signup",
      ip,
      userAgent,
    });

    await writeAuditLog({
      agencyId,
      actorRole: "admin",
      actorName: input.ownerName,
      actorPortal: "onboarding",
      actorScope: `agency:${slug}`,
      action: "agency.signup",
      entityType: "agency",
      entityId: agencyId,
      summary: `${input.agencyName} started a ${trialDays}-day free trial`,
      after: {
        name: input.agencyName,
        ownerName: input.ownerName,
        ownerPhone: input.ownerPhone,
        ownerEmail: email,
        trialEndsAt,
        inviteId: invite?.id ?? "",
      },
      ip,
      userAgent,
    });

    const response = Response.json(
      {
        ok: true,
        agency: {
          id: agencyId,
          slug,
          name: input.agencyName,
          planTier: "trial",
          subscriptionStatus: "trialing",
          trialEndsAt,
          trialDays,
        },
        redirectTo: "/dashboard",
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );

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
