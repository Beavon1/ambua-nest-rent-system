import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies, plots, reminderSchedules } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { asc, desc } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { addDaysToISO, getTodayISO } from "@/lib/format";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requirePlatformOwner, requireWriteAccess } from "@/lib/tenant-guard";

export const dynamic = "force-dynamic";

const signupAgencySchema = z.object({
  name: z.string().trim().min(2, "Agency or landlord business name is required").max(160),
  displayName: z.string().trim().max(160).optional().default(""),
  ownerName: z.string().trim().min(2, "Owner / manager name is required").max(160),
  phone: z.string().trim().max(60).optional().default(""),
  email: z.string().trim().max(140).optional().default(""),
  address: z.string().trim().max(240).optional().default("Kenya"),
  paybillNumber: z.string().trim().max(40).optional().default(""),
  defaultCommissionRate: z.coerce.number().min(0).max(100).optional().default(5),
  firstPlotName: z.string().trim().max(160).optional().default(""),
  firstLandlordName: z.string().trim().max(160).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "list agency workspaces");
    if (denied) return denied;
    const ownerDenied = await requirePlatformOwner(actor);
    if (ownerDenied) return ownerDenied;

    const rows = await withDatabaseReady(() =>
      db
        .select()
        .from(agencies)
        .orderBy(desc(agencies.isPrimary), asc(agencies.createdAt))
    );
    const workspaces = rows.map(({ passwordHash: _omitted, ...safe }) => {
      void _omitted;
      return safe;
    });
    return Response.json({ workspaces }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/workspaces] Error:", error);
    return Response.json(
      { error: "Failed to list workspaces" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body as Record<string, unknown> | null)
    );
    const denied = requireRoles(actor, ["admin"], "create agency workspaces");
    if (denied) return denied;
    const ownerDenied = await requirePlatformOwner(actor);
    if (ownerDenied) return ownerDenied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = signupAgencySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        {
          error:
            parsed.error.issues[0]?.message ?? "Invalid agency signup details",
        },
        { status: 400 }
      );
    }

    const created = await withDatabaseReady(async () => {
      const id = `ag-${crypto.randomUUID().slice(0, 10)}`;
      const slug =
        parsed.data.name
          .toLowerCase()
          .replace(/[^a-z0-9]+/g, "-")
          .replace(/(^-|-$)/g, "")
          .slice(0, 32) +
        "-" +
        id.slice(-4);

      const today = getTodayISO();
      const trialEndsAt = addDaysToISO(today, 30);
      const prefix =
        parsed.data.name
          .replace(/[^a-zA-Z0-9]/g, "")
          .slice(0, 5)
          .toUpperCase() || "RENT";

      const [agency] = await db
        .insert(agencies)
        .values({
          id,
          slug,
          name: parsed.data.name,
          displayName: parsed.data.displayName || parsed.data.name,
          ownerName: parsed.data.ownerName,
          phone: parsed.data.phone,
          email: parsed.data.email,
          address: parsed.data.address,
          paybillNumber: parsed.data.paybillNumber || "",
          accountPrefix: prefix,
          defaultCommissionRate: parsed.data.defaultCommissionRate,
          currency: "KES",
          stampTitle: parsed.data.name.toUpperCase(),
          stampSubtitle: `${parsed.data.address.split(",")[0] || "KENYA"} • OFFICIAL`.toUpperCase(),
          stampFooter: "PAID & VERIFIED",
          receiptThankYouNote: `Thank you for your timely rent payment! Managed by ${parsed.data.name}.`,
          planTier: "trial",
          subscriptionStatus: "trialing",
          trialStartedAt: today,
          trialEndsAt,
          monthlyPlanPrice: 1000,
          showPoweredBy: true,
          isPrimary: false,
        })
        .returning();

      await db.insert(reminderSchedules).values({
        id: `rem-sched-${id}`,
        agencyId: id,
      });

      if (parsed.data.firstPlotName) {
        await db.insert(plots).values({
          id: `plot-${crypto.randomUUID().slice(0, 10)}`,
          agencyId: id,
          name: parsed.data.firstPlotName,
          code: parsed.data.firstPlotName
            .replace(/[^a-zA-Z0-9]/g, "")
            .slice(0, 6)
            .toUpperCase(),
          location: parsed.data.address,
          landlordName: parsed.data.firstLandlordName || parsed.data.ownerName,
          commissionRate: parsed.data.defaultCommissionRate,
          totalUnits: 10,
        });
      }

      return agency;
    });

    return Response.json({ workspace: created }, { status: 201 });
  } catch (error) {
    console.error("[POST /api/workspaces] Error:", error);
    return Response.json(
      { error: "Failed to create agency workspace" },
      { status: 500 }
    );
  }
}
