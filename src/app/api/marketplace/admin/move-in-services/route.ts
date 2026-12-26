import crypto from "crypto";
import { NextRequest } from "next/server";
import { asc, eq } from "drizzle-orm";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { moveInServices } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { requireMarketplaceAdmin } from "@/lib/marketplace/admin-guard";
import { internalError } from "@/lib/marketplace/admin-errors";
import {
  normalizeMoveInCategory,
  validateMoveInServiceInput,
} from "@/lib/marketplace/move-in-services";
import { isAllowedMutationOrigin, originDeniedResponse } from "@/lib/marketplace/security";

export const dynamic = "force-dynamic";

/** GET /api/marketplace/admin/move-in-services — full directory incl. unverified (platform admin). */
export async function GET(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const { denied } = await requireMarketplaceAdmin(request);
      if (denied) return denied;
      const category = normalizeMoveInCategory(request.nextUrl.searchParams.get("category") ?? "");
      const rows = await db
        .select()
        .from(moveInServices)
        .where(category ? eq(moveInServices.category, category) : undefined)
        .orderBy(asc(moveInServices.category), asc(moveInServices.name))
        .limit(500);
      return Response.json({ services: rows }, { headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return internalError(error);
  }
}

/** POST /api/marketplace/admin/move-in-services — create a provider (platform admin, audited). */
export async function POST(request: NextRequest) {
  try {
    return await withDatabaseReady(async () => {
      const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
      const { actor, denied } = await requireMarketplaceAdmin(request, body);
      if (denied) return denied;
      if (!isAllowedMutationOrigin(request)) return originDeniedResponse();

      const validated = validateMoveInServiceInput(body ?? {});
      if (!validated.ok) {
        return Response.json(
          { error: validated.error, field: validated.field, code: "MOVE_IN_SERVICE_INVALID" },
          { status: 422, headers: { "Cache-Control": "no-store" } }
        );
      }

      const [created] = await db
        .insert(moveInServices)
        .values({ id: `movein_${crypto.randomUUID().slice(0, 12)}`, ...validated.value })
        .returning();

      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "move_in_service.create",
        entityType: "move_in_service",
        entityId: created.id,
        summary: `${created.name} (${created.category}) added to move-in directory`,
        after: { name: created.name, category: created.category, verified: created.verified, active: created.active },
        ip: request.headers.get("x-forwarded-for") ?? "",
        userAgent: request.headers.get("user-agent") ?? "",
      });

      return Response.json({ service: created }, { status: 201, headers: { "Cache-Control": "no-store" } });
    });
  } catch (error) {
    return internalError(error);
  }
}
