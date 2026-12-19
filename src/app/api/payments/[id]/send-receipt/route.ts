import { NextRequest } from "next/server";
import { db } from "@/db";
import { payments } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";
import {
  assertSameAgency,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { z } from "zod";

export const dynamic = "force-dynamic";

const sendReceiptSchema = z.object({
  mode: z.enum(["cloud", "manual_sent", "auto"]).optional().default("cloud"),
  actorRole: z.string().trim().max(40).optional().default("admin"),
  actorName: z.string().trim().max(120).optional().default("Admin / Agent"),
});

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  try {
    const { id } = await context.params;
    const body = await request.json().catch(() => ({}));
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "dispatch official WhatsApp rent receipts"
    );
    if (denied) return denied;

    const subscriptionDenied = await requireWriteAccess(actor);
    if (subscriptionDenied) return subscriptionDenied;


    const parsed = sendReceiptSchema.safeParse(body);
    const mode = parsed.success ? parsed.data.mode : "cloud";

    const result = await withDatabaseReady(async () => {
      const [pay] = await db
        .select()
        .from(payments)
        .where(eq(payments.id, id))
        .limit(1);
      if (!pay) return { error: "Payment not found", status: 404 as const };

      const agErr = assertSameAgency(actor, pay.agencyId, "payment receipt");
      if (agErr) return { response: agErr };

      const delivery = await dispatchWhatsAppReceipt({
        paymentId: id,
        mode,
        actorRole: "admin",
        actorName: parsed.success ? parsed.data.actorName : "Admin / Agent",
      });
      return { delivery, status: 200 as const };
    });

    if ("response" in result && result.response) return result.response;
    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ ok: true, delivery: result.delivery });
  } catch (error) {
    console.error("[POST /api/payments/[id]/send-receipt] Error:", error);
    return Response.json(
      {
        ok: false,
        error:
          error instanceof Error
            ? error.message
            : "Failed to trigger WhatsApp receipt delivery",
      },
      { status: 500 }
    );
  }
}
