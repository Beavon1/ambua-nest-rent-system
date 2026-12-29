import crypto from "crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { asc, eq } from "drizzle-orm";
import { db } from "@/db";
import { withVendorDispatchDatabaseReady } from "@/db/bootstrap";
import { vendors } from "@/db/schema";
import { requireRoles, requireActorScope, resolveActorContext } from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { writeAuditLog } from "@/lib/audit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { normalizeVendorTrade, vendorTradeLabel } from "@/lib/repair-routing";
import { sanitizePlainLine } from "@/lib/sanitize";

export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store" };

const vendorSchema = z.object({
  name: z.string().trim().min(2, "A fundi needs a name.").max(120),
  trade: z.enum(["plumbing", "electrical", "carpentry", "painting", "general"]).optional(),
  phone: z.string().trim().max(40).optional().default(""),
  area: z.string().trim().max(120).optional().default(""),
  /** Landlord identity key or phone; '' for an agency-wide fundi. */
  landlordId: z.string().trim().max(60).optional().default(""),
  landlordPhone: z.string().trim().max(40).optional().default(""),
  landlordName: z.string().trim().max(160).optional().default(""),
  isActive: z.boolean().optional().default(true),
});

/**
 * GET /api/vendors — the workspace's fundi directory.
 *
 * `?landlordId=` narrows to one landlord's own fundis, `?trade=` to one trade and
 * `?includeInactive=1` shows retired fundis. The list is always scoped to the
 * signed-in workspace; a vendor id from another agency is invisible.
 */
export async function GET(request: NextRequest) {
  return withVendorDispatchDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const query = request.nextUrl.searchParams;
    const landlordFilter = (query.get("landlordId") ?? "").trim();
    const tradeFilter = (query.get("trade") ?? "").trim();
    const includeInactive = query.get("includeInactive") === "1";

    const rows = await db
      .select()
      .from(vendors)
      .where(eq(vendors.workspaceId, actor.agencyId))
      .orderBy(asc(vendors.name));

    const filtered = rows.filter((row) => {
      if (!includeInactive && row.isActive === false) return false;
      if (landlordFilter && row.landlordId !== normalizeKenyanPhone(landlordFilter || "")) return false;
      if (tradeFilter && row.trade !== tradeFilter) return false;
      return true;
    });

    return Response.json(
      {
        vendors: filtered.map((row) => ({
          ...row,
          tradeLabel: vendorTradeLabel(row.trade),
          scope: row.landlordId ? "landlord" : "agency",
        })),
      },
      { headers: NO_STORE }
    );
  });
}

/**
 * POST /api/vendors — add an agency-wide fundi or a landlord's own fundi.
 *
 * `landlordId` is canonicalised to the same phone key the rest of the system
 * uses to identify a landlord, so a landlord-assigned fundi is picked only for
 * that landlord's repairs.
 */
export async function POST(request: NextRequest) {
  return withVendorDispatchDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "manage the vendors / fundis directory");
    if (denied) return denied;
    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    const parsed = vendorSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Check the fundi details.", code: "INVALID_INPUT" },
        { status: 400, headers: NO_STORE }
      );
    }
    const trade = normalizeVendorTrade(parsed.data.trade);
    const rawLandlord = parsed.data.landlordId || parsed.data.landlordPhone;
    const landlordKey = rawLandlord ? normalizeKenyanPhone(rawLandlord) : "";
    if (rawLandlord && !landlordKey) {
      return Response.json(
        { error: "A landlord fundi needs a valid Kenyan landlord phone number.", code: "INVALID_LANDLORD" },
        { status: 400, headers: NO_STORE }
      );
    }

    const now = new Date();
    const [row] = await db
      .insert(vendors)
      .values({
        id: `ven-${crypto.randomUUID().slice(0, 12)}`,
        workspaceId: actor.agencyId,
        landlordId: landlordKey,
        landlordName: landlordKey
          ? sanitizePlainLine(parsed.data.landlordName, 160) || "Landlord"
          : "",
        name: sanitizePlainLine(parsed.data.name, 120),
        trade,
        phone: sanitizePlainLine(parsed.data.phone, 40),
        area: sanitizePlainLine(parsed.data.area, 120),
        isActive: parsed.data.isActive,
        createdAt: now,
        updatedAt: now,
      })
      .returning();

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "vendor.created",
      entityType: "vendor",
      entityId: row.id,
      summary: `Added ${landlordKey ? "landlord" : "agency"} fundi ${row.name} (${vendorTradeLabel(row.trade)})${row.area ? ` · ${row.area}` : ""}.`,
      after: { name: row.name, trade: row.trade, landlordId: row.landlordId, phone: row.phone, area: row.area },
    });

    return Response.json({ vendor: row, tradeLabel: vendorTradeLabel(row.trade) }, { status: 201, headers: NO_STORE });
  });
}

/** DELETE /api/vendors?purge=1 with `id` in the query is not supported — use /[id]. */
export async function DELETE() {
  return Response.json(
    { error: "Deactivate a fundi at DELETE /api/vendors/[id].", code: "USE_ID_ROUTE" },
    { status: 405, headers: NO_STORE }
  );
}
