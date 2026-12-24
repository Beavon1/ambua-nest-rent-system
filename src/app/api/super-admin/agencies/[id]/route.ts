import { NextRequest } from "next/server";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner } from "@/lib/tenant-guard";
import { addDaysIso, parseAgencyDate } from "@/lib/agency-auth";
import { writeAuditLog } from "@/lib/audit";
import { PLAN_UNIT_LIMITS } from "@/lib/platform-billing-core";

export const dynamic = "force-dynamic";

const PAID_TIERS = ["starter", "pro", "unlimited"] as const;
type PaidTier = (typeof PAID_TIERS)[number];

/** Unit ceilings per plan tier — enforced when a plan is activated. */
const TIER_UNIT_LIMITS: Record<PaidTier, number> = PLAN_UNIT_LIMITS;

const patchSchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("extend_trial"),
    days: z.union([z.literal(14), z.literal(30)]),
  }),
  z.object({
    action: z.literal("activate_plan"),
    planTier: z.enum(PAID_TIERS),
    months: z.number().int().min(1).max(12).optional().default(1),
  }),
  z.object({ action: z.literal("suspend") }),
  z.object({ action: z.literal("reactivate") }),
]);

/**
 * PATCH /api/super-admin/agencies/[id] — plan & trial control.
 *
 * Actions:
 *   extend_trial  +14 or +30 days (from the later of now / current trial end)
 *   activate_plan set starter|pro|unlimited, `subscription_ends_at` = now + N months
 *   suspend       block all access immediately
 *   reactivate    restore a suspended workspace
 */
export async function PATCH(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;

    const { id } = await params;
    const agencyId = (id ?? "").trim();
    if (!agencyId) {
      return Response.json(
        { error: "Agency id is required.", code: "INVALID_INPUT" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const body = await request.json().catch(() => null);
    const parsed = patchSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error: parsed.error.issues[0]?.message ?? "Unsupported action.",
          code: "INVALID_INPUT",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [agency] = await db
      .select()
      .from(agencies)
      .where(eq(agencies.id, agencyId))
      .limit(1);
    if (!agency) {
      return Response.json(
        { error: "Agency not found.", code: "NOT_FOUND" },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }
    if (agency.isPlatformOwner) {
      return Response.json(
        {
          error:
            "The platform owner workspace is always active and cannot be suspended or downgraded.",
          code: "PLATFORM_OWNER_PROTECTED",
        },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      );
    }

    const now = new Date();
    const before = {
      planTier: agency.planTier,
      subscriptionStatus: agency.subscriptionStatus,
      trialEndsAt: agency.trialEndsAt,
      subscriptionEndsAt: agency.subscriptionEndsAt?.toISOString() ?? "",
      maxUnitsLimit: agency.maxUnitsLimit,
    };
    const update: Partial<typeof agencies.$inferInsert> = { updatedAt: now };
    let summary = "";

    if (parsed.data.action === "extend_trial") {
      const current = parseAgencyDate(agency.trialEndsAt);
      const base = current && current.getTime() > now.getTime() ? current : now;
      update.trialEndsAt = addDaysIso(base, parsed.data.days);
      update.subscriptionStatus = "trialing";
      // A manual trial extension clears a lapsed paid period so the banner and
      // the guard agree that this workspace is trialing again.
      update.subscriptionEndsAt = null;
      summary = `Trial extended by ${parsed.data.days} days`;
    }

    if (parsed.data.action === "activate_plan") {
      const tier: PaidTier = parsed.data.planTier;
      const months = parsed.data.months;
      update.planTier = tier;
      update.subscriptionStatus = "active";
      update.subscriptionEndsAt = new Date(
        now.getTime() + months * 30 * 24 * 60 * 60 * 1000
      );
      update.maxUnitsLimit = TIER_UNIT_LIMITS[tier];
      summary = `Plan activated: ${tier} for ${months} month(s)`;
    }

    if (parsed.data.action === "suspend") {
      update.subscriptionStatus = "suspended";
      summary = "Agency suspended";
    }

    if (parsed.data.action === "reactivate") {
      const paidUntil = agency.subscriptionEndsAt;
      const planActive =
        agency.planTier !== "trial" &&
        paidUntil !== null &&
        paidUntil.getTime() > now.getTime();
      update.subscriptionStatus = planActive ? "active" : "trialing";
      if (!planActive) {
        update.trialEndsAt = addDaysIso(now, 14);
      }
      summary = planActive
        ? "Agency reactivated on its paid plan"
        : "Agency reactivated with a 14-day grace trial";
    }

    const [updated] = await db
      .update(agencies)
      .set(update)
      .where(eq(agencies.id, agencyId))
      .returning();

    await writeAuditLog({
      agencyId,
      actor,
      action: `super_admin.${parsed.data.action}`,
      entityType: "agency",
      entityId: agencyId,
      summary: `${summary} — ${agency.name}`,
      before,
      after: {
        planTier: updated.planTier,
        subscriptionStatus: updated.subscriptionStatus,
        trialEndsAt: updated.trialEndsAt,
        subscriptionEndsAt: updated.subscriptionEndsAt?.toISOString() ?? "",
        maxUnitsLimit: updated.maxUnitsLimit,
      },
      metadata: { targetAgency: agency.name, targetSlug: agency.slug },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    return Response.json(
      {
        ok: true,
        agency: {
          id: updated.id,
          name: updated.name,
          planTier: updated.planTier,
          subscriptionStatus: updated.subscriptionStatus,
          trialEndsAt: updated.trialEndsAt,
          subscriptionEndsAt: updated.subscriptionEndsAt?.toISOString() ?? "",
          maxUnitsLimit: updated.maxUnitsLimit,
        },
        message: summary,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
