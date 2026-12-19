import { NextRequest } from "next/server";
import crypto from "crypto";
import { z } from "zod";
import { desc } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencyInvites } from "@/db/schema";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { generateInviteToken } from "@/lib/agency-auth";
import { writeAuditLog } from "@/lib/audit";

export const dynamic = "force-dynamic";

function appBaseUrl(request: NextRequest): string {
  const configured = (process.env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) return configured.replace(/\/+$/, "");
  const proto = request.headers.get("x-forwarded-proto") ?? "https";
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host") ?? "";
  return host ? `${proto}://${host}` : "";
}

const createSchema = z.object({
  invitedAgencyName: z.string().trim().max(150).optional().default(""),
  invitedPhone: z.string().trim().max(30).optional().default(""),
  invitedEmail: z.string().trim().max(150).optional().default(""),
  trialDays: z.number().int().min(1).max(365).optional().default(30),
});

function inviteStatus(invite: typeof agencyInvites.$inferSelect): {
  status: "available" | "used" | "revoked" | "expired";
  label: string;
} {
  if (invite.revokedAt) return { status: "revoked", label: "Revoked" };
  if (invite.usedByAgencyId) return { status: "used", label: "Used" };
  if (invite.expiresAt && invite.expiresAt.getTime() <= Date.now()) {
    return { status: "expired", label: "Expired" };
  }
  return { status: "available", label: "Available" };
}

/** GET /api/super-admin/invites — recent invite links with their status. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;

    const baseUrl = appBaseUrl(request);
    const invites = await db
      .select()
      .from(agencyInvites)
      .orderBy(desc(agencyInvites.createdAt))
      .limit(50);

    return Response.json(
      {
        invites: invites.map((invite) => {
          const state = inviteStatus(invite);
          const url = `${baseUrl}/onboarding/${encodeURIComponent(invite.inviteToken)}`;
          return {
            id: invite.id,
            inviteToken: invite.inviteToken,
            invitedAgencyName: invite.invitedAgencyName,
            invitedPhone: invite.invitedPhone,
            invitedEmail: invite.invitedEmail,
            trialDays: invite.trialDays,
            usedByAgencyId: invite.usedByAgencyId,
            expiresAt: invite.expiresAt ? invite.expiresAt.toISOString() : "",
            createdAt: invite.createdAt.toISOString(),
            status: state.status,
            statusLabel: state.label,
            url,
          };
        }),
        baseUrl,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}

/**
 * POST /api/super-admin/invites — mint a 30-day trial invite link.
 *
 * Returns the absolute onboarding URL and a ready-to-send WhatsApp message, so
 * the super admin only has to copy/paste. Links expire after 14 days unused and
 * are single-use.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;

    const body = await request.json().catch(() => null);
    const parsed = createSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Check the invite details.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    const token = generateInviteToken();
    const expiresAt = new Date(now.getTime() + 14 * 24 * 60 * 60 * 1000);

    const [invite] = await db
      .insert(agencyInvites)
      .values({
        id: `inv-${crypto.randomUUID().slice(0, 12)}`,
        inviteToken: token,
        invitedAgencyName: parsed.data.invitedAgencyName,
        invitedPhone: parsed.data.invitedPhone,
        invitedEmail: parsed.data.invitedEmail,
        trialDays: parsed.data.trialDays,
        usedByAgencyId: "",
        createdBy: actor.actorName || "Platform Owner",
        createdAt: now,
        expiresAt,
      })
      .returning();

    const baseUrl = appBaseUrl(request);
    const url = `${baseUrl}/onboarding/${encodeURIComponent(token)}`;
    const greeting = parsed.data.invitedAgencyName
      ? `Hello ${parsed.data.invitedAgencyName},`
      : "Hello,";
    const whatsappMessage =
      `${greeting} Ambua Nest Realty invites you to start a ${parsed.data.trialDays}-day FREE trial of our ` +
      `Property & Rent Management System — tenant records, M-Pesa rent collection, water billing ` +
      `and official receipts.\n\nStart here:\n${url}\n\n` +
      `Ambua Nest Realty · Reg BN-P7SEBWY7 · KRA PIN A017460595Z · +254 722 712 935`;

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "super_admin.invite_created",
      entityType: "agency_invite",
      entityId: invite.id,
      summary: `Trial invite created${parsed.data.invitedAgencyName ? ` for ${parsed.data.invitedAgencyName}` : ""}`,
      after: {
        trialDays: parsed.data.trialDays,
        invitedPhone: parsed.data.invitedPhone,
        expiresAt: expiresAt.toISOString(),
      },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        invite: {
          id: invite.id,
          inviteToken: token,
          url,
          whatsappMessage,
          trialDays: invite.trialDays,
          expiresAt: expiresAt.toISOString(),
          status: "available",
          statusLabel: "Available",
          invitedAgencyName: invite.invitedAgencyName,
          invitedPhone: invite.invitedPhone,
          createdAt: invite.createdAt.toISOString(),
        },
      },
      { status: 201, headers: { "Cache-Control": "no-store" } }
    );
  });
}
