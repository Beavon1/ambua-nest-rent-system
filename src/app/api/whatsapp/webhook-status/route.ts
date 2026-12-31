import crypto from "crypto";
import { NextRequest } from "next/server";
import { and, desc, eq, inArray } from "drizzle-orm";
import { z } from "zod";
import { db } from "@/db";
import { whatsappMessages } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import {
  advanceWhatsAppStatus,
  findAgencyForWaMessage,
  isWhatsAppStatus,
  recordWhatsAppMessage,
} from "@/lib/whatsapp-log";
import { requireActorScope, requireRoles, resolveActorContext } from "@/lib/rbac";
import { formatEAT } from "@/lib/time-eat";

export const dynamic = "force-dynamic";

const statusSchema = z.object({
  waMessageId: z.string().trim().min(3).max(160),
  status: z.enum(["sent", "delivered", "read", "failed"]),
  recipientPhone: z.string().trim().max(40).optional().default(""),
  errorCode: z.coerce.number().int().min(0).max(100000).optional().default(0),
  errorMessage: z.string().trim().max(400).optional().default(""),
  /** Meta retries the same event; the caller can flag it explicitly. */
  retry: z.boolean().optional().default(false),
  agencyId: z.string().trim().max(80).optional().default(""),
});

/**
 * POST /api/whatsapp/webhook-status — persist a delivery event.
 *
 * Mirrors what /api/whatsapp/webhook does with Meta's `statuses` array, but as a
 * small, authenticated endpoint the admin console and the retry tooling can
 * call directly. Rows advance monotonically (sent → delivered → read) and a
 * `failed` event stores Meta's error code plus the retry flag, which is what the
 * "Failed / Needs Retry" filter reads.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const rawBody = await request.text().catch(() => "");
    let body: unknown = null;
    try {
      body = rawBody ? JSON.parse(rawBody) : null;
    } catch {
      return Response.json({ error: "Invalid JSON payload" }, { status: 400 });
    }
    const parsed = statusSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid status payload" },
        { status: 400 }
      );
    }

    // Two accepted callers: Meta (HMAC over raw body bytes) or an authenticated admin session.
    const signature = request.headers.get("x-hub-signature-256") ?? "";
    const appSecret = process.env.WHATSAPP_APP_SECRET?.trim() ?? "";
    let signedOk = false;
    if (appSecret && signature) {
      const expected =
        "sha256=" +
        crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
      signedOk =
        expected.length === signature.length &&
        crypto.timingSafeEqual(Buffer.from(expected), Buffer.from(signature));
    }

    let agencyId = signedOk ? parsed.data.agencyId : "";
    if (!signedOk) {
      const actor = await resolveActorContext(request, body as Record<string, unknown> | null);
      const denied = requireRoles(
        actor,
        ["admin"],
        "update WhatsApp message delivery statuses"
      );
      if (denied) return denied;
      agencyId = actor.agencyId;
    }
    if (!agencyId) {
      /**
       * NEVER default to the platform workspace. An event nobody owns (unknown
       * message id, signed body without an agency, session without a workspace)
       * is acknowledged and dropped, so one agency's delivery status can never
       * be written into another agency's log.
       */
      const found = await findAgencyForWaMessage(parsed.data.waMessageId);
      if (!found?.agencyId) {
        return Response.json(
          { ok: true, updated: false, reason: "unknown_workspace" },
          { headers: { "Cache-Control": "no-store" } }
        );
      }
      agencyId = found.agencyId;
    }

    const errorText = [
      parsed.data.errorCode ? `code ${parsed.data.errorCode}` : "",
      parsed.data.errorMessage,
      parsed.data.retry ? "retry requested" : "",
    ]
      .filter(Boolean)
      .join(" · ");

    const persisted = isWhatsAppStatus(parsed.data.status)
      ? await advanceWhatsAppStatus({
          agencyId,
          waMessageId: parsed.data.waMessageId,
          status: parsed.data.status,
          error: errorText,
          recipientPhone: parsed.data.recipientPhone,
        })
      : { updated: false, reason: "unsupported status" };

    if (!persisted.updated && parsed.data.retry) {
      // An unknown message id that needs a retry still belongs in the log.
      await recordWhatsAppMessage({
        agencyId,
        direction: "outbound",
        waMessageId: parsed.data.waMessageId,
        recipientPhone: parsed.data.recipientPhone,
        status: "failed",
        error: errorText || "Status callback received for an unknown message id.",
        provider: "webhook",
        attempts: 1,
      });
    }

    return Response.json({
      ok: true,
      updated: persisted.updated,
      reason: persisted.reason,
      status: parsed.data.status,
      retryFlagged: Boolean(parsed.data.retry),
      errorCode: parsed.data.errorCode,
    });
  });
}

/**
 * GET /api/whatsapp/webhook-status?filter=failed|retry|all — the admin delivery
 * monitor (especially the "Failed / Needs Retry" view).
 */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;
    if (actor.role !== "admin") {
      return Response.json({ error: "Admin access required." }, { status: 403 });
    }

    const filter = new URL(request.url).searchParams.get("filter") ?? "all";
    const statusFilter: string[] | undefined = filter === "failed" ? ["failed"] : undefined;

    const rows = await db
      .select()
      .from(whatsappMessages)
      .where(
        and(
          eq(whatsappMessages.agencyId, actor.agencyId),
          eq(whatsappMessages.direction, "outbound"),
          statusFilter ? inArray(whatsappMessages.status, statusFilter) : undefined
        )
      )
      .orderBy(desc(whatsappMessages.createdAt))
      .limit(100);

    const filtered = rows.filter((row) => {
      if (filter === "retry") {
        return (
          row.status === "failed" ||
          /retry/i.test(row.error ?? "") ||
          (/quiet hours/i.test(row.error ?? "") && row.status === "queued")
        );
      }
      if (filter === "failed") return row.status === "failed";
      return true;
    });

    return Response.json(
      {
        filter,
        messages: filtered.map((row) => ({
          id: row.id,
          waMessageId: row.waMessageId,
          status: row.status,
          error: row.error,
          recipientPhone: row.recipientPhone,
          relatedType: row.relatedType,
          relatedId: row.relatedId,
          templateName: row.templateName,
          bodyPreview: row.bodyPreview,
          attempts: row.attempts,
          createdAt: row.createdAt.toISOString(),
          createdAtEAT: formatEAT(row.createdAt),
          needsRetry: row.status === "failed" || /retry/i.test(row.error ?? ""),
        })),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  });
}
