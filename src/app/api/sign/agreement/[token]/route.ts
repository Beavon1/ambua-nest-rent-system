import { NextRequest } from "next/server";
import { db } from "@/db";
import {
  agencies,
  agreements,
  houseInspections,
  inspectionPhotos,
  plots,
  systemNotifications,
  tenants,
} from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { and, asc, eq, or } from "drizzle-orm";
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

const signAgreementSchema = z.object({
  mode: z.enum(["online", "offline_upload"]).default("online"),
  signerName: z.string().trim().min(2, "Full name is required").max(160),
  signatureData: z.string().max(4_000_000).optional().default(""),
  signedFileName: z.string().trim().max(260).optional().default(""),
  signedFileUrl: z.string().max(6_000_000).optional().default(""),
});

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    const ip = clientIpFromRequest(request);
    const failGate = checkFailureRateLimit({
      key: "sign-agreement",
      identity: ip,
      limit: 10,
      windowMs: 15 * 60 * 1000,
    });
    if (!failGate.ok) return rateLimitResponse(failGate.retryAfterMs);
    const reqGate = checkRateLimit({
      key: "sign-agreement-req",
      identity: ip,
      limit: 60,
      windowMs: 60 * 1000,
    });
    if (!reqGate.ok) return rateLimitResponse(reqGate.retryAfterMs);

    const { token } = await context.params;
    const result = await withDatabaseReady(async () => {
      const [agreement] = await db
        .select()
        .from(agreements)
        .where(eq(agreements.signToken, token))
        .limit(1);

      if (!agreement) return null;

      const [tenant] = await db
        .select()
        .from(tenants)
        .where(eq(tenants.id, agreement.tenantId))
        .limit(1);
      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, agreement.plotId))
        .limit(1);
      const [agencyRow] = plot
        ? await db
            .select()
            .from(agencies)
            .where(eq(agencies.id, plot.agencyId))
            .limit(1)
        : [];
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

      const [inspection] = await db
        .select()
        .from(houseInspections)
        .where(
          or(
            eq(houseInspections.agreementId, agreement.id),
            eq(houseInspections.tenantId, agreement.tenantId)
          )
        )
        .limit(1);

      const photos = inspection
        ? await db
            .select()
            .from(inspectionPhotos)
            .where(eq(inspectionPhotos.inspectionId, inspection.id))
            .orderBy(asc(inspectionPhotos.areaLabel))
        : [];

      return {
        agreement,
        tenant,
        plot,
        agency,
        inspection: inspection ?? null,
        inspectionPhotos: photos,
      };
    });

    if (!result) {
      recordRateLimitFailure({
        key: "sign-agreement",
        identity: ip,
        windowMs: 15 * 60 * 1000,
      });
      return Response.json(
        { error: "Agreement signing link not found or expired." },
        { status: 404, headers: { "Cache-Control": "no-store" } }
      );
    }

    return Response.json(result, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/sign/agreement/[token]] Error:", error);
    return Response.json(
      { error: "Failed to load tenancy agreement" },
      { status: 500 }
    );
  }
}

export async function POST(
  request: NextRequest,
  context: { params: Promise<{ token: string }> }
) {
  try {
    // Public endpoint: throttle signature submissions per IP.
    const limit = checkRateLimit({
      key: "sign-agreement",
      identity: clientIpFromRequest(request),
      limit: 20,
      windowMs: 5 * 60 * 1000,
    });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

    const { token } = await context.params;
    const body = await request.json();
    const parsed = signAgreementSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid signature data" },
        { status: 400 }
      );
    }

    const result = await withDatabaseReady(async () => {
      const [existing] = await db
        .select()
        .from(agreements)
        .where(eq(agreements.signToken, token))
        .limit(1);

      if (!existing) {
        return { error: "Agreement not found", status: 404 as const };
      }

      // STRICT IMMUTABILITY GUARD
      if (existing.isLocked || existing.workflowStage === "executed") {
        return {
          error:
            "This tenancy agreement is already Signed & Locked (Immutable) and cannot be altered or re-signed.",
          status: 403 as const,
        };
      }

      if (parsed.data.mode === "offline_upload" && !parsed.data.signedFileUrl) {
        return {
          error: "Please upload your signed agreement PDF or scan.",
          status: 400 as const,
        };
      }

      const [plot] = await db
        .select()
        .from(plots)
        .where(eq(plots.id, existing.plotId))
        .limit(1);

      const today = getTodayISO();
      const now = new Date();
      const nowIso = now.toISOString();

      let history: Array<Record<string, unknown>> = [];
      try {
        history = JSON.parse(existing.versionHistoryJson || "[]");
        if (!Array.isArray(history)) history = [];
      } catch {
        history = [];
      }

      history.push({
        version: existing.version || 1,
        updatedAt: nowIso,
        updatedBy: parsed.data.signerName,
        note:
          parsed.data.mode === "offline_upload"
            ? `Tenant uploaded offline signed copy (${parsed.data.signedFileName || "signed-agreement"}). Record Signed & Locked (Immutable).`
            : "Tenant signed tenancy agreement online via direct signing link. Record Signed & Locked (Immutable).",
        monthlyRent: existing.monthlyRent,
        depositAmount: existing.depositAmount,
        workflowStage: "executed",
      });

      const [updated] = await db
        .update(agreements)
        .set({
          tenantSignedAt: today,
          signedAt: today,
          tenantSignMethod: parsed.data.mode,
          tenantSignatureName: parsed.data.signerName,
          tenantSignatureData: parsed.data.signatureData,
          signedFileName: parsed.data.signedFileName,
          signedFileUrl: parsed.data.signedFileUrl,
          workflowStage: "executed",
          status: "active",
          isLocked: true,
          lockedAt: nowIso,
          lockedReason: `Signed (${parsed.data.mode}) by ${parsed.data.signerName}`,
          versionHistoryJson: JSON.stringify(history),
          updatedAt: now,
        })
        .where(eq(agreements.id, existing.id))
        .returning();

      // Lock attached Move-In inspection & photos upon signing
      const linkedInspections = await db
        .select()
        .from(houseInspections)
        .where(
          or(
            eq(houseInspections.agreementId, existing.id),
            eq(houseInspections.tenantId, existing.tenantId)
          )
        );
      for (const ins of linkedInspections) {
        if (!ins.moveInLocked) {
          await db
            .update(houseInspections)
            .set({
              agreementId: ins.agreementId || existing.id,
              moveInLocked: true,
              moveInLockedAt: nowIso,
              moveInSignedAt: ins.moveInSignedAt || today,
              moveInSignedBy: ins.moveInSignedBy || parsed.data.signerName,
              updatedAt: now,
            })
            .where(eq(houseInspections.id, ins.id));
        }
        await db
          .update(inspectionPhotos)
          .set({ isLocked: true, lockedAt: nowIso })
          .where(
            and(
              eq(inspectionPhotos.inspectionId, ins.id),
              eq(inspectionPhotos.phase, "move_in"),
              eq(inspectionPhotos.isLocked, false)
            )
          );
      }

      if (plot) {
        await db.insert(systemNotifications).values([
          {
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "agent",
            category: "agreement",
            title: `Tenant Executed & Locked Agreement — ${plot.name}`,
            message: `${parsed.data.signerName} signed (${parsed.data.mode}). Agreement & Move-In photos are now Signed & Locked (Immutable).`,
            relatedId: updated.id,
          },
          {
            id: `ntf-${crypto.randomUUID().slice(0, 10)}`,
            agencyId: plot.agencyId,
            recipientRole: "caretaker",
            category: "agreement",
            title: `Tenant Executed & Locked Agreement — ${plot.name}`,
            message: `${parsed.data.signerName} signed (${parsed.data.mode}). Downloadable immutable copy ready.`,
            relatedId: updated.id,
          },
        ]);
      }

      return { agreement: updated, status: 200 as const };
    });

    if ("error" in result) {
      return Response.json({ error: result.error }, { status: result.status });
    }

    return Response.json({ ok: true, agreement: result.agreement });
  } catch (error) {
    console.error("[POST /api/sign/agreement/[token]] Error:", error);
    const msg =
      error instanceof Error
        ? error.message
        : "Failed to submit agreement signature";
    const status = msg.includes("Immutable") ? 403 : 500;
    return Response.json({ error: msg }, { status });
  }
}
