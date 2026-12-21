import { NextRequest } from "next/server";
import { z } from "zod";
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import { plots, stkPushRequests, tenants } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  assertPlotScope,
  forbiddenResponse,
  getAccessiblePlotIds,
  requireActorScope,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { staffCan } from "@/lib/staff";
import {
  STK_STATUSES,
  requestStkPush,
  stkEnvironment,
  stkStatusLabel,
} from "@/lib/mpesa-stk";
import { isChargeType } from "@/lib/payment-rails";
import { loadPlotRails } from "@/lib/payment-rails";
import { buildAccountReference } from "@/lib/payment-rails";

export const dynamic = "force-dynamic";

/**
 * M-Pesa STK Push prompts (rent, penalty, water, power).
 *
 * SECURITY: the Daraja consumer key/secret, passkey and callback token live in
 * the environment only. This route never returns them — it reports whether STK
 * is configured and, when it is not, tells the caller to use the manual
 * WhatsApp prompt instead.
 */
const requestSchema = z.object({
  tenantId: z.string().trim().min(1, "Tenant is required"),
  chargeType: z.enum(["penalty", "rent", "water", "power", "mixed"]).default("rent"),
  amount: z.coerce.number().positive("Enter an amount greater than zero"),
  phone: z.string().trim().max(40).optional().default(""),
  /** `paybill` | `till` | `landlord_number` */
  destination: z.enum(["paybill", "till", "landlord_number"]).optional().default("paybill"),
  notes: z.string().trim().max(300).optional().default(""),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    const roleErr = requireRoles(actor, ["admin", "caretaker"], "view STK Push prompts");
    if (roleErr) return roleErr;

    const status = request.nextUrl.searchParams.get("status") ?? "";
    const conditions = [eq(stkPushRequests.agencyId, actor.agencyId)];
    if (actor.role === "caretaker") {
      const allowedPlots = await getAccessiblePlotIds(actor);
      if (!allowedPlots || allowedPlots.length === 0) {
        return Response.json(
          {
            requests: [],
            stkConfigured: stkEnvironment().configured,
            stkProblems: stkEnvironment().problems,
            canPrompt: false,
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }
      conditions.push(inArray(stkPushRequests.plotId, allowedPlots));
    }
    if (STK_STATUSES.includes(status as (typeof STK_STATUSES)[number])) {
      conditions.push(eq(stkPushRequests.status, status));
    }

    const rows = await withDatabaseReady(() =>
      db
        .select()
        .from(stkPushRequests)
        .where(and(...conditions))
        .orderBy(desc(stkPushRequests.createdAt))
        .limit(100)
    );

    const tenantIds = Array.from(new Set(rows.map((row) => row.tenantId).filter(Boolean)));
    const tenantRows = tenantIds.length
      ? await db
          .select({
            id: tenants.id,
            fullName: tenants.fullName,
            unitNumber: tenants.unitNumber,
            plotName: plots.name,
          })
          .from(tenants)
          .leftJoin(plots, eq(plots.id, tenants.plotId))
          .where(inArray(tenants.id, tenantIds))
      : [];

    const byId = new Map(tenantRows.map((row) => [row.id, row]));
    const env = stkEnvironment();

    return Response.json(
      {
        requests: rows.map((row) => ({
          ...row,
          statusLabel: stkStatusLabel(row.status),
          tenantName: byId.get(row.tenantId)?.fullName ?? "",
          unitNumber: byId.get(row.tenantId)?.unitNumber ?? "",
          plotName: byId.get(row.tenantId)?.plotName ?? "",
          createdAt: row.createdAt.toISOString(),
          completedAt: row.completedAt ? row.completedAt.toISOString() : "",
        })),
        // Only ever the boolean + human-readable problems — never the secrets.
        stkConfigured: env.configured,
        stkProblems: env.problems,
        canPrompt: staffCan(actor, "direct_write"),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/mpesa/stk-push] Error:", error);
    return Response.json({ error: "Failed to load STK Push requests" }, { status: 500 });
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body ?? undefined);
    const roleErr = requireRoles(actor, ["admin"], "send an M-Pesa STK Push prompt");
    if (roleErr) return roleErr;
    if (!staffCan(actor, "direct_write")) {
      return forbiddenResponse(
        "Forbidden: field agents cannot prompt a tenant's phone. Ask the office to send it."
      );
    }
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = requestSchema.safeParse(body ?? {});
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid prompt", code: "INVALID_INPUT" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [row] = await db
        .select({ tenant: tenants, plot: plots })
        .from(tenants)
        .innerJoin(plots, eq(plots.id, tenants.plotId))
        .where(
          and(eq(tenants.id, parsed.data.tenantId), eq(tenants.agencyId, actor.agencyId))
        )
        .limit(1);

      if (!row) return { error: "Tenant not found in this workspace.", status: 404 as const };

      const scopeErr = assertPlotScope(actor, row.plot, "prompt this tenant");
      if (scopeErr) return { response: scopeErr };

      const { summary, rail } = await loadPlotRails(actor.agencyId, row.plot.id);
      const accountReference = buildAccountReference({
        rule: rail.accountRefRule,
        unitNumber: row.tenant.unitNumber,
        fallbackPrefix: summary.agencyName ? "" : "",
      });

      const chargeType = isChargeType(parsed.data.chargeType) ? parsed.data.chargeType : "rent";
      const prompt = await requestStkPush({
        agencyId: actor.agencyId,
        plotId: row.plot.id,
        tenantId: row.tenant.id,
        chargeType,
        amount: parsed.data.amount,
        phone: parsed.data.phone || row.tenant.phone,
        rail: rail.rail,
        destination: parsed.data.destination,
        businessNo: rail.businessNo,
        accountReference,
        notes: parsed.data.notes,
        actorName: actor.actorName || "Agency admin",
      });

      return { prompt, tenant: row.tenant, plot: row.plot, rail };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    const { prompt } = result;
    const status =
      prompt.ok && prompt.code !== "DUPLICATE"
        ? 201
        : prompt.code === "DUPLICATE"
          ? 200
          : prompt.code === "MANUAL_FALLBACK"
            ? 409
            : 502;

    return Response.json(
      {
        ok: prompt.ok,
        code: prompt.code ?? "",
        error: prompt.ok ? undefined : prompt.error,
        fallbackMode: prompt.fallbackMode,
        manualPrompt:
          prompt.fallbackMode === "manual_whatsapp"
            ? "This rail cannot be prompted — send the copy-ready WhatsApp prompt from Payments → Prompts."
            : undefined,
        request: prompt.request
          ? {
              id: prompt.request.id,
              status: prompt.request.status,
              statusLabel: stkStatusLabel(prompt.request.status),
              checkoutRequestId: prompt.request.checkoutRequestId,
              amount: prompt.request.amount,
              phone: prompt.request.phone,
              chargeType: prompt.request.chargeType,
              fallbackMode: prompt.request.fallbackMode,
            }
          : null,
        tenant: { id: result.tenant.id, fullName: result.tenant.fullName, unitNumber: result.tenant.unitNumber },
        rail: result.rail,
      },
      { status }
    );
  } catch (error) {
    console.error("[POST /api/mpesa/stk-push] Error:", error);
    return Response.json({ error: "Failed to send the STK Push prompt" }, { status: 500 });
  }
}
