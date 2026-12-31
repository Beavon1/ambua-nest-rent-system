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
import { resolveFinancialIdentity } from "@/lib/assistant-financial-tools";

export const dynamic = "force-dynamic";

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
      const geminiConfigured = Boolean(process.env.GEMINI_API_KEY?.trim());

      return { logs: rows, cloudConfigured, geminiConfigured };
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

    // The simulator's sender number is resolved from the authenticated account,
    // never trusted from the request body. This also gives send-report tools the
    // registered WhatsApp destination for the current owner/team member.
    const financialIdentity = await withDatabaseReady(() =>
      resolveFinancialIdentity({ actor })
    );

    const result = await withDatabaseReady(() =>
      processWhatsAppAiChat({
        agencyId: actor.agencyId,
        senderPhone: financialIdentity.phone,
        message: sanitizeMultilineText(parsed.data.message, 2000),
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
