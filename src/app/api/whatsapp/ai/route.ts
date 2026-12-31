import crypto from "crypto";
import { NextRequest } from "next/server";
import { db } from "@/db";
import { whatsappAiLogs } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import {
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";
import {
  processWhatsAppAiChat,
  type VerifiedWhatsAppRole,
} from "@/lib/whatsapp-ai";
import { sanitizeMultilineText } from "@/lib/sanitize";
import { getCurrentPeriod } from "@/lib/format";
import { getWorkspacePayload } from "@/lib/workspace-server";
import {
  ASSISTANT_MODEL,
  isAssistantModelConfigured,
  runAssistantTurn,
} from "@/lib/assistant/engine";
import type { AssistantIdentity } from "@/lib/assistant/identity";
import { resolveAssistantBrandingForRequest } from "@/lib/assistant/branding-server";

export const dynamic = "force-dynamic";

/**
 * Maps the already-authorised simulator actor into the assistant's verified
 * identity.
 *
 * Every field comes from `resolveActorContext` (session cookie) or, for an
 * Agency Admin only, from the explicit `simulate*` payload — never from the
 * model. Returns null for caretaker/scout scopes, which get no financial data.
 */
async function buildSimulationIdentity(input: {
  agencyId: string;
  actorRole: string;
  staffUserId: string;
  staffRole: string;
  actorName: string;
  simRole: VerifiedWhatsAppRole | undefined;
  landlordName: string | undefined;
  tenantId: string | undefined;
  period: string;
}): Promise<AssistantIdentity | null> {
  const common = {
    verified: true,
    source: "session" as const,
    agencyId: input.agencyId,
    phone: "",
  };

  if (input.simRole === "admin") {
    return {
      ...common,
      role: "admin",
      actorName: input.actorName || "Agency Admin",
      landlordName: "",
      tenantId: "",
      staffUserId: input.staffUserId,
      staffRole: input.staffRole || "agency_owner",
      scopeSummary: `Simulator (agency workspace, ${input.agencyId})`,
    };
  }

  if (input.simRole === "landlord") {
    let landlordName = (input.landlordName ?? "").trim();
    // Admin simulating a landlord without naming one: fall back to the first
    // landlord in THEIR OWN workspace, resolved through the scoped loader.
    if (!landlordName && input.actorRole === "admin") {
      const ws = await getWorkspacePayload(input.period, input.agencyId, {
        role: "admin",
      });
      landlordName = ws.plots[0]?.landlordName ?? "";
    }
    if (!landlordName) return null;
    return {
      ...common,
      role: "landlord",
      actorName: landlordName,
      landlordName,
      tenantId: "",
      staffUserId: "",
      staffRole: "",
      scopeSummary: `Simulator (landlord ${landlordName})`,
    };
  }

  if (input.simRole === "tenant") {
    let tenantId = (input.tenantId ?? "").trim();
    if (!tenantId && input.actorRole === "admin") {
      const ws = await getWorkspacePayload(input.period, input.agencyId, {
        role: "admin",
      });
      tenantId = ws.tenants[0]?.id ?? "";
    }
    if (!tenantId) return null;
    return {
      ...common,
      role: "tenant",
      actorName: input.actorName || "Tenant",
      landlordName: "",
      tenantId,
      staffUserId: "",
      staffRole: "",
      scopeSummary: `Simulator (tenant ${tenantId})`,
    };
  }

  // caretaker / guest / scout_only — no financial scope.
  return null;
}

const chatSchema = z.object({
  message: z.string().trim().min(1, "Please enter a message").max(2000),
  senderPhone: z.string().trim().max(40).optional().default(""),
  billingPeriod: z.string().trim().optional(),
  simulateRole: z
    .enum(["admin", "landlord", "caretaker", "tenant", "guest"])
    .optional(),
  simulateLandlordName: z.string().trim().max(160).optional(),
  simulateCaretakerName: z.string().trim().max(160).optional(),
  simulateTenantId: z.string().trim().max(120).optional(),
});

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const data = await withDatabaseReady(async () => {
      // Portal sessions see only their own conversations. Matching on the role
      // alone would leak every other caretaker's / tenant's chat history.
      const rows =
        actor.role === "admin"
          ? await db
              .select()
              .from(whatsappAiLogs)
              .where(eq(whatsappAiLogs.agencyId, actor.agencyId))
              .orderBy(desc(whatsappAiLogs.createdAt))
              .limit(80)
          : actor.actorName
          ? await db
              .select()
              .from(whatsappAiLogs)
              .where(
                and(
                  eq(whatsappAiLogs.agencyId, actor.agencyId),
                  eq(whatsappAiLogs.verifiedRole, actor.role),
                  eq(whatsappAiLogs.verifiedActorName, actor.actorName)
                )
              )
              .orderBy(desc(whatsappAiLogs.createdAt))
              .limit(40)
          : [];

      const cloudConfigured = Boolean(
        process.env.WHATSAPP_CLOUD_ACCESS_TOKEN?.trim() &&
          process.env.WHATSAPP_PHONE_NUMBER_ID?.trim()
      );
      const openAiConfigured = Boolean(process.env.OPENAI_API_KEY?.trim());

      return {
        logs: rows,
        cloudConfigured,
        openAiConfigured,
        // Diagnostics: which Gemini model the assistant engine is actually
        // calling (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`). Read-only,
        // and the fastest way to confirm a deployment is on a live model.
        assistantModel: ASSISTANT_MODEL,
      };
    });

    return Response.json(data);
  } catch (error) {
    console.error("[GET /api/whatsapp/ai] Error:", error);
    return Response.json(
      { error: "Failed to load WhatsApp AI logs" },
      { status: 500 }
    );
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const parsed = chatSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid AI message" },
        { status: 400 }
      );
    }

    // Strict RBAC guard: Only Agency Admin can simulate arbitrary roles inside their own agency.
    // Non-admins are strictly pinned to their own verified role & scope — body simulate* fields are ignored!
    let effectiveSimRole: VerifiedWhatsAppRole | undefined =
      parsed.data.simulateRole;
    let effectiveLandlord = parsed.data.simulateLandlordName;
    let effectiveCaretaker = parsed.data.simulateCaretakerName;
    let effectiveTenantId = parsed.data.simulateTenantId;

    if (actor.role !== "admin") {
      effectiveSimRole = actor.role;
      effectiveLandlord = actor.landlordName;
      effectiveCaretaker = actor.caretakerName;
      effectiveTenantId = actor.tenantId;
    }

    const period =
      parsed.data.billingPeriod && /^\d{4}-\d{2}$/.test(parsed.data.billingPeriod)
        ? parsed.data.billingPeriod
        : getCurrentPeriod();
    const message = sanitizeMultilineText(parsed.data.message, 2000);

    /**
     * Gemini function-calling path.
     *
     * Only runs for a scope that maps to a real, verified identity (admin,
     * landlord or tenant). Caretaker/guest scopes fall through to the existing
     * rule engine, which already refuses financial disclosure for them.
     *
     * The model is NOT chosen here: the simulator shares `runAssistantTurn`,
     * so it inherits `GEMINI_MODEL` / `gemini-3.5-flash-lite` and the engine's
     * 404 → fallback-model and 400 → no-thinking retries. Do not hard-code a
     * model in this route — that is how the `gemini-2.5-flash` outage reached
     * the widget.
     */
    const identity = await withDatabaseReady(() =>
      buildSimulationIdentity({
        agencyId: actor.agencyId,
        actorRole: actor.role,
        staffUserId: actor.userId || "",
        staffRole: actor.staffRole || "",
        actorName: actor.actorName || "",
        simRole: effectiveSimRole,
        landlordName: effectiveLandlord,
        tenantId: effectiveTenantId,
        period,
      })
    );

    if (identity && isAssistantModelConfigured()) {
      /**
       * Branding comes from the simulated identity's OWN `agencyId` (already
       * pinned to the signed-in actor's workspace above), so the reply speaks
       * as this agency — its name, its contacts, its payment instructions — and
       * never as Ambua Nest Realty when the workspace belongs to someone else.
       */
      const branding = await withDatabaseReady(() =>
        resolveAssistantBrandingForRequest({ whatsappAgencyId: identity.agencyId })
      );
      const turn = await withDatabaseReady(() =>
        runAssistantTurn({
          identity,
          branding,
          messages: [{ role: "user", content: message }],
          pathname: "/dashboard",
          period,
          liveUnits: "",
        })
      );

      const logId = `wai-${crypto.randomUUID().slice(0, 12)}`;
      const intent = turn.toolCalls[0]?.name ?? "general";
      await withDatabaseReady(() =>
        db.insert(whatsappAiLogs).values({
          id: logId,
          agencyId: identity.agencyId,
          senderPhone: parsed.data.senderPhone || "",
          verifiedRole: identity.role,
          verifiedActorName: identity.actorName,
          scopeSummary: identity.scopeSummary,
          inboundMessage: message,
          aiReply: turn.reply,
          intent,
          handoffRequired: false,
          privacyBlocked: false,
          channel: "simulator",
          provider: "gemini",
          whatsappMessageId: "",
        })
      );

      return Response.json({
        ok: true,
        result: {
          logId,
          agencyId: identity.agencyId,
          verifiedRole: identity.role,
          verifiedActorName: identity.actorName,
          scopeSummary: identity.scopeSummary,
          reply: turn.reply,
          intent,
          handoffRequired: false,
          privacyBlocked: false,
          provider: turn.provider,
          toolsUsed: turn.toolCalls.map((t) => t.name),
        },
      });
    }

    const result = await withDatabaseReady(() =>
      processWhatsAppAiChat({
        agencyId: actor.agencyId,
        senderPhone: parsed.data.senderPhone,
        message,
        channel: "simulator",
        billingPeriod: parsed.data.billingPeriod,
        simulateRole: effectiveSimRole,
        simulateLandlordName: effectiveLandlord,
        simulateCaretakerName: effectiveCaretaker,
        simulateTenantId: effectiveTenantId,
      })
    );

    return Response.json({ ok: true, result });
  } catch (error) {
    console.error("[POST /api/whatsapp/ai] Error:", error);
    return Response.json(
      {
        ok: false,
        error: "Failed to process WhatsApp AI message",
      },
      { status: 500 }
    );
  }
}
