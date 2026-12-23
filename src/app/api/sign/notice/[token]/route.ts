import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agencies,
  plots,
  systemNotifications,
  tenants,
  vacateNotices,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, eq } from "drizzle-orm";
import { z } from "zod";
import crypto from "crypto";
import { getTodayISO } from "@/lib/format";
import {
  checkFailureRateLimit,
  checkRateLimit,
  clientIpFromRequest,
  rateLimitResponse,
  recordRateLimitFailure,
} from "@/lib/rate-limit";

export const dynamic = "force-dynamic";

const signNoticeSchema = z.object({
  signerName: z.string().trim().min(2, "Full legal name is required").max(160),
  signatureData: z.string().max(4_000_000).optional().default(""),
  agreed: z.boolean().refine((v) => v === true, {
    message: "Please confirm you accept the 30-day vacate notice terms.",
  }),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const ip = clientIpFromRequest(request);
    const failGate = checkFailureRateLimit({
      key: "sign-notice",
      identity: ip,
      limit: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!failGate.ok) return rateLimitResponse(failGate.retryAfterMs);
    const reqGate = checkRateLimit({
      key: "sign-notice-req",
      identity: ip,
      limit: 60,
      windowMs: 60 * 1000,
    });
    if (!reqGate.ok) return rateLimitResponse(reqGate.retryAfterMs);

    const { token } = await context.params;
    const data = await withDatabaseReady(async () => {
      const [notice] = await db
        .select()
        .from(vacateNotices)
        .where(eq(vacateNotices.signToken, token))
        .limit(1);

      if (!notice) return null;

      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, notice.tenantId))
        .limit(1);
      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, notice.plotId))
        .limit(1);
      const [agencyRow] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, notice.agencyId))
        .limit(1);
      const agency = agencyRow
        ? (({
            passwordHash: _ph,
            ownerEmail: _oe,
            ownerPhone: _op,
            isPlatformOwner: _ipo,
            ...safe
          }) => {
            void _ph;
            void _oe;
            void _op;
            void _ipo;
            return safe;
          })(agencyRow)
        : null;

      return { notice, tenant, plot, agency };
    });

    if (!data) {
      recordRateLimitFailure({
        key: "sign-notice",
        identity: ip,
        windowMs: 15 * 60 * 1000,
      });
      return Response.json(
        { error: "Signing link not found or expired." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(data, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/sign/notice/[token]] Error:", error);
    return Response.json({ error: "Failed to load notice" }, { status: 500 });
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const limit = checkRateLimit({
      key: "sign-notice",
      identity: clientIpFromRequest(request),
      limit: 20,
      windowMs: 5 * 60 * 1000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const { token } = await context.params;
    const body = await request.json();
    const parsed = signNoticeSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid signature" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(vacateNotices)
        .where(eq(vacateNotices.signToken, token))
        .limit(1);

      if (!existing) {
        return { error: "Signing link not found", status: 404 as const };
      }

      // A notice can only be signed once, and only while it is still live.
      // Without this guard a completed or cancelled notice could be re-signed
      // and silently flipped back to "signed".
      if (
        existing.status === "signed" ||
        existing.status === "completed" ||
        existing.status === "cancelled"
      ) {
        return {
          error:
            "This vacate notice has already been signed or closed and can no longer be re-signed.",
          status: 409 as const,
        };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, existing.plotId))
        .limit(1);
      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, existing.tenantId))
        .limit(1);

      const today = getTodayISO();
      const now = new Date();

      const [updated] = await db
        .update(vacateNotices)
        .set({
          status: "signed",
          tenantSignedAt: today,
          tenantSignatureName: parsed.data.signerName,
          tenantSignatureData: parsed.data.signatureData,
          updatedAt: now,
        })
        .where(eq(vacateNotices.id, existing.id))
        .returning();

      // Never resurrect a tenant who has already vacated.
      if (tenant && tenant.status !== "vacated") {
        await db
          .update(tenants)
          .set({ status: "notice", updatedAt: now })
          .where(and(eq(tenants.id, existing.tenantId), eq(tenants.status, "active")));
      }

      if (plot) {
        await db.insert(systemNotifications).values([
          {
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "agent",
            category: "notice",
            title: `Tenant Signed 30-Day Notice Online — ${plot.name} (${tenant?.unitNumber ?? ""})`,
            message: `${parsed.data.signerName} signed online via signing link. Effective vacate date: ${updated.vacateDate}.`,
            relatedId: updated.id,
          },
          {
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "caretaker",
            category: "notice",
            title: `Tenant Signed 30-Day Notice Online — ${plot.name} (${tenant?.unitNumber ?? ""})`,
            message: `${parsed.data.signerName} signed online. Downloadable signed copy is ready.`,
            relatedId: updated.id,
          },
        ]);
      }

      return { notice: updated, status: 200 as const };
    });

    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ ok: true, notice: result.notice });
  } catch (error) {
    console.error("[POST /api/sign/notice/[token]] Error:", error);
    return Response.json(
      { error: "Failed to sign vacate notice" },
      { status: 500 }
    );
  }
}
