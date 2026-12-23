import crypto from "crypto";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { currentBillingMonth } from "@/lib/portal-link-server";
import {
  forbiddenResponse,
  getAccessiblePlotIds,
  requireRoles,
  resolveActorContext,
} from "@/lib/rbac";
import { requireWriteAccess } from "@/lib/tenant-guard";
import { listMeterUnits, readingInputSchema, saveMeterReading } from "@/lib/water-readings";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };

/** The units whose meters this person reads, with last month's figures. */
export async function GET(request: NextRequest) {
  return withDatabaseReady(async () => {
    const actor = await resolveActorContext(request);
    const denied = requireRoles(actor, ["admin", "caretaker"], "view meter readings");
    if (denied) return denied;
    const period = request.nextUrl.searchParams.get("period") || currentBillingMonth();
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(period)) {
      return Response.json({ error: "Choose the billing month" }, { status: 400 });
    }
    return Response.json(
      {
        billingPeriod: period,
        units: await listMeterUnits({
          agencyId: actor.agencyId,
          plotIds: await getAccessiblePlotIds(actor),
          billingPeriod: period,
        }),
        canCorrectPrevious: actor.role === "admin",
        // Keeps one person's unsent work apart from another's on a shared phone.
        scope: `login:${crypto
          .createHash("sha256")
          .update([actor.agencyId, actor.role, actor.userId, actor.caretakerName].join("|"))
          .digest("hex")}`,
      },
      { headers: NO_STORE }
    );
  });
}

export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request);
    const denied =
      requireRoles(actor, ["admin", "caretaker"], "enter meter readings") ??
      (await requireWriteAccess(actor));
    if (denied) return denied;
    if (actor.staffRole === "field_agent") {
      return forbiddenResponse("Field agents cannot enter water bills. Ask the caretaker or the office.");
    }
    const parsed = readingInputSchema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0].message }, { status: 400 });
    }
    const result = await saveMeterReading({
      agencyId: actor.agencyId,
      plotIds: await getAccessiblePlotIds(actor),
      reading: parsed.data,
      actorName: actor.actorName,
      actorRole: actor.role,
      canCorrectPrevious: actor.role === "admin",
      currentMonth: currentBillingMonth(),
    });
    return result.ok
      ? Response.json({ unit: result.unit }, { headers: NO_STORE })
      : Response.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  });
}
