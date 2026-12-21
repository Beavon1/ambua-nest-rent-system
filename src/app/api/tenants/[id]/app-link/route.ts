import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { plots, tenants } from "@/db/schema";
import { mintAccessCode } from "@/lib/access-codes";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { dispatchWhatsApp } from "@/lib/whatsapp-dispatch";

export const dynamic = "force-dynamic";

const bodySchema = z.object({
  send: z.boolean().optional().default(false),
});

/** `YYYY-MM` — one app-link WhatsApp per tenant per month (idempotency). */
function currentPeriod(): string {
  const kenya = new Date(Date.now() + 3 * 60 * 60 * 1000);
  return `${kenya.getUTCFullYear()}-${String(kenya.getUTCMonth() + 1).padStart(2, "0")}`;
}

/**
 * POST /api/tenants/[id]/app-link — the tenant's personal app-access link.
 *
 * Access codes are stored hash-only (the plaintext is shown once), so each
 * call mints a fresh 180-day tenant code; every previously sent link keeps
 * working until it is revoked from Settings → Access codes.
 *
 * With `send: true` the link is also delivered to the tenant on WhatsApp
 * (idempotent per tenant per month), and the absolute URL is returned for the
 * console's copy-to-clipboard.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await params;
    const body = await request.json().catch(() => ({}));
    const actor = await withDatabaseReady(() => resolveActorContext(request, body));
    const denied = requireRoles(actor, ["admin"], "issue tenant app links");
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = bodySchema.safeParse(body ?? {});
    const send = parsed.success ? parsed.data.send : false;

    const result = await withDatabaseReady(async () => {
      const [tenant] = await db
        .select({
          id: tenants.id,
          fullName: tenants.fullName,
          unitNumber: tenants.unitNumber,
          phone: tenants.phone,
          status: tenants.status,
          plotName: plots.name,
        })
        .from(tenants)
        .innerJoin(plots, eq(plots.id, tenants.plotId))
        .where(and(eq(tenants.id, id), eq(plots.agencyId, actor.agencyId)))
        .limit(1);
      if (!tenant) return { error: "Tenant not found.", status: 404 as const };

      const minted = await mintAccessCode({
        agencyId: actor.agencyId,
        role: "tenant",
        tenantId: tenant.id,
        label: `App link — ${tenant.plotName} Unit ${tenant.unitNumber}`,
        createdBy: (actor.actorName || "Agency Console").slice(0, 160),
      });

      const origin = request.nextUrl.origin;
      const path = `/app/${minted.code}`;
      const url = `${origin}${path}`;

      let sent = false;
      let outcome = "";
      if (send) {
        const phone = normalizeKenyanPhone(tenant.phone);
        if (!phone) {
          outcome = "No phone number on record for this tenant.";
        } else {
          const firstName = (tenant.fullName || "there").split(/\s+/)[0];
          const dispatch = await dispatchWhatsApp({
            agencyId: actor.agencyId,
            to: phone,
            body:
              `Hi ${firstName}! Here is your personal portal link for rent balances, receipts and water bills:\n` +
              `${url}\n` +
              `Open it on this page to download the Android app too.`,
            idempotencyKey: `tenant-app-link:${tenant.id}:${currentPeriod()}`,
            urgent: true,
          });
          sent = dispatch.outcome === "sent";
          outcome = dispatch.outcome;
          if (dispatch.error) outcome = `${dispatch.outcome}: ${dispatch.error}`;
        }
      }

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "tenants.app_link_issued",
        entityType: "tenant",
        entityId: tenant.id,
        summary: `App link ${send ? "copied & sent" : "created"} for ${tenant.fullName} (Unit ${tenant.unitNumber}).`,
        metadata: { path, sent, outcome },
      });

      return { code: minted.code, path, url, sent, outcome, tenantName: tenant.fullName };
    });

    if ("error" in result && result.error) {
      return Response.json(
        { error: result.error },
        { status: result.status, headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[POST /api/tenants/[id]/app-link] Error:", error);
    return Response.json({ error: "Could not create the app link." }, { status: 500 });
  }
}
