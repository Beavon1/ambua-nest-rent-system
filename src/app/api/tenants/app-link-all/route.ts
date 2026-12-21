import { NextRequest } from "next/server";
import { eq } from "drizzle-orm";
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

/** `YYYY-MM` — one app-link WhatsApp per tenant per month (idempotency). */
function currentPeriod(): string {
  const kenya = new Date(Date.now() + 3 * 60 * 60 * 1000);
  return `${kenya.getUTCFullYear()}-${String(kenya.getUTCMonth() + 1).padStart(2, "0")}`;
}

interface SendFailure {
  name: string;
  unit: string;
  reason: string;
}

/**
 * POST /api/tenants/app-link-all — send every active tenant their personal
 * app-access link on WhatsApp.
 *
 * Each tenant gets a fresh 180-day access code (codes are hash-only, so a
 * plaintext link cannot be recovered later) and one dispatch per month per
 * tenant — re-running the action never spams anyone. Sends run in small
 * batches so a large roster cannot hold the request open past its timeout.
 */
export async function POST(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const denied = requireRoles(actor, ["admin"], "send tenant app links");
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const result = await withDatabaseReady(async () => {
      const rows = await db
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
        .where(eq(plots.agencyId, actor.agencyId))
        .limit(500);

      const active = rows.filter((row) => row.status === "active").slice(0, 200);
      const origin = request.nextUrl.origin;
      const period = currentPeriod();

      let sent = 0;
      let queued = 0;
      let failed = 0;
      let noPhone = 0;
      const failures: SendFailure[] = [];

      const sendOne = async (tenant: (typeof active)[number]) => {
        const phone = normalizeKenyanPhone(tenant.phone);
        if (!phone) {
          noPhone += 1;
          return;
        }
        try {
          const minted = await mintAccessCode({
            agencyId: actor.agencyId,
            role: "tenant",
            tenantId: tenant.id,
            label: `App link — ${tenant.plotName} Unit ${tenant.unitNumber}`,
            createdBy: (actor.actorName || "Agency Console").slice(0, 160),
          });
          const url = `${origin}/app/${minted.code}`;
          const firstName = (tenant.fullName || "there").split(/\s+/)[0];
          const dispatch = await dispatchWhatsApp({
            agencyId: actor.agencyId,
            to: phone,
            body:
              `Hi ${firstName}! Here is your personal portal link for rent balances, receipts and water bills:\n` +
              `${url}\n` +
              `Open it on this page to download the Android app too.`,
            idempotencyKey: `tenant-app-link:${tenant.id}:${period}`,
            urgent: true,
          });
          if (dispatch.outcome === "sent") {
            sent += 1;
          } else if (dispatch.outcome === "skipped_duplicate") {
            queued += 1; // already sent this month — counted as delivered
          } else if (dispatch.outcome === "queued_quiet_hours") {
            queued += 1;
          } else {
            failed += 1;
            if (failures.length < 10) {
              failures.push({
                name: tenant.fullName,
                unit: tenant.unitNumber,
                reason: dispatch.error || dispatch.outcome,
              });
            }
          }
        } catch (error) {
          failed += 1;
          if (failures.length < 10) {
            failures.push({
              name: tenant.fullName,
              unit: tenant.unitNumber,
              reason: error instanceof Error ? error.message : "send failed",
            });
          }
        }
      };

      // Batches of 5 keep a large roster inside the request timeout.
      for (let i = 0; i < active.length; i += 5) {
        await Promise.all(active.slice(i, i + 5).map(sendOne));
      }

      return {
        total: active.length,
        sent,
        queued,
        failed,
        noPhone,
        failures,
      };
    });

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "tenants.app_link_broadcast",
      entityType: "tenant",
      summary: `App links sent to ${result.sent + result.queued} of ${result.total} active tenants (${result.noPhone} without a phone, ${result.failed} failed).`,
      metadata: {
        sent: result.sent,
        queued: result.queued,
        failed: result.failed,
        noPhone: result.noPhone,
      },
    });

    return Response.json(
      {
        ...result,
        message: `App link sent to ${result.sent + result.queued} of ${result.total} active tenants${
          result.noPhone ? ` (${result.noPhone} skipped — no phone)` : ""
        }${result.failed ? `, ${result.failed} failed` : ""}.`,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/tenants/app-link-all] Error:", error);
    return Response.json(
      { error: "Could not send the app links. Try again shortly." },
      { status: 500 }
    );
  }
}
