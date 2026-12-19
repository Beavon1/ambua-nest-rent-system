import { NextRequest } from "next/server";
import { sql } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { resolveActorContext } from "@/lib/rbac";
import {
  evaluateSubscription,
  requirePlatformOwner,
  type SubscriptionState,
} from "@/lib/tenant-guard";
import { parseAgencyDate } from "@/lib/agency-auth";

export const dynamic = "force-dynamic";

interface AgencyRow {
  id: string;
  slug: string;
  name: string;
  owner_name: string;
  owner_phone: string;
  owner_email: string;
  plan_tier: string;
  subscription_status: string;
  trial_started_at: string;
  trial_ends_at: string;
  subscription_ends_at: string | null;
  max_units_limit: number;
  is_platform_owner: boolean;
  is_primary: boolean;
  created_at: string;
}

/**
 * GET /api/super-admin/agencies — subscription & billing metadata only.
 *
 * PRIVACY WALL: the platform owner sees billing identity (agency name, contact
 * email/phone, plan, trial end, subscription status, created date) and nothing
 * else. No plots, units, tenants, payments, M-Pesa pastes or portal links are
 * ever selected here — the query touches the `agencies` table alone.
 *
 * Platform owner only (`agencies.is_platform_owner = TRUE`).
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = await requirePlatformOwner(actor);
    if (denied) return denied;

    const result = await db.execute(sql`
      SELECT
        a.id,
        a.slug,
        a.name,
        a.owner_name,
        a.owner_phone,
        a.owner_email,
        a.plan_tier,
        a.subscription_status,
        a.trial_started_at,
        a.trial_ends_at,
        a.subscription_ends_at,
        a.max_units_limit,
        a.is_platform_owner,
        a.is_primary,
        a.created_at
      FROM agencies a
      ORDER BY a.is_primary DESC, a.created_at ASC
    `);

    const rows = (result.rows ?? []) as unknown as AgencyRow[];

    const list = rows.map((row) => {
      const trialEndsAt = parseAgencyDate(row.trial_ends_at);
      const subscriptionEndsAt = row.subscription_ends_at
        ? new Date(row.subscription_ends_at)
        : null;
      const evaluation = evaluateSubscription({
        subscriptionStatus: row.subscription_status as SubscriptionState,
        trialEndsAt,
        subscriptionEndsAt:
          subscriptionEndsAt && !Number.isNaN(subscriptionEndsAt.getTime())
            ? subscriptionEndsAt
            : null,
        isPlatformOwner: Boolean(row.is_platform_owner),
      });

      return {
        id: row.id,
        slug: row.slug,
        name: row.name,
        ownerName: row.owner_name,
        ownerPhone: row.owner_phone,
        ownerEmail: row.owner_email,
        planTier: row.plan_tier,
        subscriptionStatus: row.subscription_status as SubscriptionState,
        state: evaluation.state as SubscriptionState,
        trialDaysRemaining: evaluation.trialDaysRemaining,
        writeAllowed: evaluation.writeAllowed,
        trialStartedAt: row.trial_started_at,
        trialEndsAt: row.trial_ends_at,
        subscriptionEndsAt: row.subscription_ends_at ?? "",
        maxUnitsLimit: Number(row.max_units_limit) || 100,
        isPlatformOwner: Boolean(row.is_platform_owner),
        isPrimary: Boolean(row.is_primary),
        createdAt: row.created_at,
        statusLabel:
          evaluation.state === "trialing"
            ? `${evaluation.trialDaysRemaining ?? 0} days left`
            : evaluation.state === "expired"
              ? "Expired"
              : evaluation.state === "suspended"
                ? "Suspended"
                : "Active",
      };
    });

    const summary = {
      totalAgencies: list.length,
      paying: list.filter((agency) => agency.state === "active").length,
      trialing: list.filter((agency) => agency.state === "trialing").length,
      active: list.filter((agency) => agency.state === "active").length,
      expired: list.filter((agency) => agency.state === "expired").length,
      suspended: list.filter((agency) => agency.state === "suspended").length,
    };

    const platform = list.find((agency) => agency.isPlatformOwner);

    return Response.json(
      {
        agencies: list,
        summary,
        platform: platform
          ? {
              id: platform.id,
              name: platform.name,
              ownerName: platform.ownerName,
              ownerPhone: platform.ownerPhone,
              planTier: platform.planTier,
            }
          : null,
        generatedAt: new Date().toISOString(),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
