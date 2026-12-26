import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq, inArray } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { marketplaceAgents, propertyListings } from "@/db/schema";
import { notFoundResponse } from "@/lib/rbac";
import { writeAuditLog } from "@/lib/audit";
import { sanitizePlainLine } from "@/lib/sanitize";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { withStructuredErrors } from "@/lib/marketplace/admin-errors";
import { PRIMARY_AGENT_ID } from "@/lib/marketplace/constants";
import { normalizeTikTokHandle } from "@/lib/marketplace/tiktok";
import { auditPatch, runListingAudit, syncApprovedListingsCount } from "@/lib/marketplace/audit-server";
import { adminMarketplaceAgentDto } from "@/lib/marketplace/dto";
import {
  issueScoutVerification,
  publicScoutDelivery,
  ScoutVerificationRateLimitError,
} from "@/lib/marketplace/scout-auth";
import { rateLimitResponse } from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const schema = z.object({
  action: z.enum([
    "verify",
    "suspend",
    "reset_pending",
    "grant_trusted_bypass",
    "revoke_trusted_bypass",
    "reset_password",
    "reset_password_link",
    "reset_password_code",
  ]),
  note: z.string().trim().max(300).optional().default(""),
  allowedSecondaryHandles: z.array(z.string().trim().max(120)).max(20).optional(),
  publishPending: z.boolean().optional().default(true),
});

/**
 * PATCH /api/marketplace/admin/agents/[id]
 *
 * Verification, suspension and trust decisions are platform-admin only. When
 * verification or trust changes, pending/live rows are re-audited: clean rows
 * may publish, review rows remain held unless trusted bypass suppresses them,
 * and hard blocks are always rejected.
 */
export const PATCH = withStructuredErrors(async (request: NextRequest, context: { params: Promise<{ id: string }> }) => {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const { actor, denied } = await requireMarketplaceAdmin(request, body);
    if (denied) return denied;
    const parsed = schema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid action" }, { status: 400 });

    const { id } = await context.params;
    const [agent] = await db.select().from(marketplaceAgents).where(eq(marketplaceAgents.id, id)).limit(1);
    if (!agent) return notFoundResponse("Agent not found");
    const isResetPasswordAction = ["reset_password", "reset_password_link", "reset_password_code"].includes(parsed.data.action);
    if (isResetPasswordAction) {
      if (agent.accountType !== "scout_only") {
        return Response.json({ error: "Password reset codes apply only to Scout profiles.", code: "SCOUT_REQUIRED" }, { status: 400 });
      }
      if (agent.verificationStatus === "suspended") {
        return Response.json({ error: "Restore the agent to pending or verified before sending a password reset.", code: "SCOUT_SUSPENDED" }, { status: 409 });
      }
      try {
        const purpose = agent.verificationStatus === "verified" && !agent.passwordHash
          ? "set_password"
          : "password_reset";
        const issued = await issueScoutVerification({ agent, purpose });
        await writeAuditLog({
          agencyId: actor.agencyId,
          actor,
          action: "marketplace.agent.reset_password",
          entityType: "marketplace_agent",
          entityId: id,
          summary: `${agent.fullName} password reset code requested by support; verification and trust unchanged`,
          before: { verificationStatus: agent.verificationStatus, trustedBypass: agent.trustedBypass },
          after: { verificationStatus: agent.verificationStatus, trustedBypass: agent.trustedBypass, delivery: publicScoutDelivery(issued.delivery) },
          ip: request.headers.get("x-forwarded-for") ?? "",
          userAgent: request.headers.get("user-agent") ?? "",
        });
        return Response.json({
          ok: true,
          agent: adminMarketplaceAgentDto(agent),
          delivery: publicScoutDelivery(issued.delivery),
          message: issued.alreadyIssued ? "A reset code was already sent; no duplicate message was dispatched." : "A one-time reset code was sent to SMS and WhatsApp.",
        });
      } catch (error) {
        if (error instanceof ScoutVerificationRateLimitError) return rateLimitResponse(error.retryAfterMs);
        throw error;
      }
    }
    const isBypassAction = parsed.data.action === "grant_trusted_bypass" || parsed.data.action === "revoke_trusted_bypass";
    if (isBypassAction && agent.accountType !== "scout_only") {
      return Response.json({ error: "Trusted bypass applies only to scout profiles." }, { status: 400 });
    }
    if (parsed.data.action === "grant_trusted_bypass" && agent.verificationStatus !== "verified") {
      return Response.json({ error: "Verify the scout before granting trusted bypass.", code: "SCOUT_NOT_VERIFIED" }, { status: 409 });
    }
    if (agent.id === PRIMARY_AGENT_ID && parsed.data.action !== "verify" && !isBypassAction) {
      return Response.json({ error: "The Ambua Nest Realty primary agency profile cannot be suspended." }, { status: 400 });
    }

    const note = sanitizePlainLine(parsed.data.note, 300);
    const by = actor.actorName || "Ambua Nest Realty";
    const now = new Date();
    let status = agent.verificationStatus;
    if (parsed.data.action === "verify") status = "verified";
    else if (parsed.data.action === "suspend") status = "suspended";
    else if (parsed.data.action === "reset_pending") status = "pending";
    const trustedBypass = parsed.data.action === "grant_trusted_bypass"
      ? true
      : parsed.data.action === "revoke_trusted_bypass"
        ? false
        : agent.trustedBypass;
    const allowedSecondaryHandles = parsed.data.allowedSecondaryHandles === undefined
      ? agent.allowedSecondaryHandles
      : parsed.data.allowedSecondaryHandles.map((handle) => normalizeTikTokHandle(handle)).filter((handle): handle is string => Boolean(handle));

    const [updated] = await db
      .update(marketplaceAgents)
      .set({
        verificationStatus: status,
        verificationNote: note || agent.verificationNote,
        verifiedBy: status === "verified" ? by : "",
        verifiedAt: status === "verified" ? now : null,
        trustedBypass,
        allowedSecondaryHandles,
        updatedAt: now,
      })
      .where(eq(marketplaceAgents.id, id))
      .returning();

    let listingsAffected = 0;
    if (status !== "verified") {
      // Suspended/pending profiles cannot keep public listings live.
      const rows = await db
        .update(propertyListings)
        .set({ moderationStatus: "pending", moderationNote: `Agent ${status}${note ? `: ${note}` : ""}`, updatedAt: now })
        .where(and(eq(propertyListings.agentId, id), eq(propertyListings.moderationStatus, "live")))
        .returning({ id: propertyListings.id });
      listingsAffected = rows.length;
    } else if (parsed.data.publishPending) {
      const candidates = await db
        .select({ listing: propertyListings })
        .from(propertyListings)
        .where(and(eq(propertyListings.agentId, id), inArray(propertyListings.moderationStatus, ["pending", "live"])))
        .limit(300);
      for (const candidate of candidates) {
        const audit = await runListingAudit({ agent: updated, listing: candidate.listing, currentListingId: candidate.listing.id });
        const decision = audit.auditStatus === "blocked"
          ? { moderationStatus: "rejected" as const, moderationNote: audit.reasons.join("; ") || "Blocked by Anti-Scam Audit Gate." }
          : audit.auditStatus === "flagged_review" && !updated.trustedBypass
            ? { moderationStatus: "pending" as const, moderationNote: audit.reasons.join("; ") }
            : { moderationStatus: "live" as const, moderationNote: "" };
        const [row] = await db
          .update(propertyListings)
          .set({ ...auditPatch(audit), ...decision, updatedAt: now })
          .where(eq(propertyListings.id, candidate.listing.id))
          .returning({ moderationStatus: propertyListings.moderationStatus });
        if (row?.moderationStatus === "live" && candidate.listing.moderationStatus !== "live") listingsAffected += 1;
      }
    }
    await syncApprovedListingsCount(id);

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: `marketplace.agent.${parsed.data.action}`,
      entityType: "marketplace_agent",
      entityId: id,
      summary: `${agent.fullName} → ${status}; trusted_bypass=${trustedBypass}; ${listingsAffected} listing(s) newly live`,
      before: { verificationStatus: agent.verificationStatus, trustedBypass: agent.trustedBypass },
      after: { verificationStatus: status, trustedBypass, allowedSecondaryHandles, note },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });
    return Response.json({ agent: adminMarketplaceAgentDto(updated), listingsAffected });
  });
});
