import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  assertPlotScope,
  notFoundResponse,
  requireActorScope,
  resolveActorContext,
} from "@/lib/rbac";
import { loadTenantAndPlot } from "@/lib/evictions-server";
import { getServiceWindowState } from "@/lib/whatsapp-delivery";
import { evictionTemplateName } from "@/lib/evictions";
import { waterTemplateName } from "@/lib/water-billing";

export const dynamic = "force-dynamic";

/**
 * GET /api/whatsapp/window?tenantId=...
 *
 * Tells the UI whether the tenant replied in the last 24 hours, so the agent
 * sees "Free-form message" or "Template: water_bill_reminder" *before* sending.
 * The same pure decision function the sender uses produces this answer, so the
 * preview can never disagree with the real delivery path.
 */
export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const scopeErr = requireActorScope(actor);
    if (scopeErr) return scopeErr;

    const tenantId = (request.nextUrl.searchParams.get("tenantId") ?? "").trim();
    if (!tenantId) {
      return Response.json({ error: "tenantId is required" }, { status: 400 });
    }

    const payload = await withDatabaseReady(async () => {
      const bundle = await loadTenantAndPlot(tenantId, actor.agencyId);
      if (!bundle) return { notFound: true as const };

      if (actor.role === "tenant") {
        return {
          error: "Tenants cannot query messaging windows.",
          status: 403 as const,
        };
      }

      const plotErr = assertPlotScope(
        actor,
        bundle.plot,
        "check the WhatsApp window for this tenant"
      );
      if (plotErr) return { response: plotErr };

      const state = await getServiceWindowState(actor.agencyId, bundle.tenant.phone);
      return {
        ...state,
        tenantId: bundle.tenant.id,
        tenantName: bundle.tenant.fullName,
        phone: bundle.tenant.phone,
        templates: {
          breachNotice: evictionTemplateName(),
          waterReminder: waterTemplateName(),
        },
      };
    });

    if ("notFound" in payload) return notFoundResponse("Tenant not found");
    if ("response" in payload) return payload.response;
    if ("error" in payload) {
      return Response.json({ error: payload.error }, { status: payload.status });
    }
    return Response.json(payload);
  } catch (error) {
    console.error("[GET /api/whatsapp/window] Error:", error);
    return Response.json(
      { error: "Failed to resolve the WhatsApp messaging window" },
      { status: 500 }
    );
  }
}
