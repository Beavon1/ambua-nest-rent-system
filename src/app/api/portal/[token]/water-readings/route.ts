import { withDatabaseReady } from "@/db/bootstrap";
import { currentBillingMonth, resolvePortalLinkWithRateLimit } from "@/lib/portal-link-server";
import { listMeterUnits, readingInputSchema, saveMeterReading } from "@/lib/water-readings";

export const dynamic = "force-dynamic";
const NO_STORE = { "Cache-Control": "no-store" };
type Params = { params: Promise<{ token: string }> };

async function resolve(request: Request, params: Params["params"]) {
  const resolved = await resolvePortalLinkWithRateLimit(request, (await params).token);
  if (!resolved.ok) return { response: resolved.response };
  if (resolved.value.role === "tenant" || !resolved.value.permissions.water_bills) {
    return {
      response: Response.json(
        { error: "This link cannot enter water readings." },
        { status: 403, headers: NO_STORE }
      ),
    };
  }
  return { value: resolved.value };
}

export async function GET(request: Request, { params }: Params) {
  return withDatabaseReady(async () => {
    const access = await resolve(request, params);
    if ("response" in access) return access.response;
    const { link, plotIds } = access.value;
    const billingPeriod =
      new URL(request.url).searchParams.get("period") || currentBillingMonth();
    return Response.json(
      {
        billingPeriod,
        units: await listMeterUnits({ agencyId: link.agencyId, plotIds, billingPeriod }),
        canCorrectPrevious: false,
      },
      { headers: NO_STORE }
    );
  });
}

export async function POST(request: Request, { params }: Params) {
  return withDatabaseReady(async () => {
    const access = await resolve(request, params);
    if ("response" in access) return access.response;
    const { link, role, plotIds } = access.value;
    const parsed = readingInputSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0].message },
        { status: 400, headers: NO_STORE }
      );
    }
    const result = await saveMeterReading({
      agencyId: link.agencyId,
      plotIds,
      reading: parsed.data,
      actorName: link.recipientName || role,
      actorRole: role,
      canCorrectPrevious: false,
      currentMonth: currentBillingMonth(),
    });
    return result.ok
      ? Response.json({ unit: result.unit }, { headers: NO_STORE })
      : Response.json({ error: result.error }, { status: result.status, headers: NO_STORE });
  });
}
