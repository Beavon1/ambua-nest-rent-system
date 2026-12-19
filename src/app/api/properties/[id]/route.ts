import type { NextRequest } from "next/server";
import { PATCH as patchPlot } from "../../plots/[id]/route";

export const dynamic = "force-dynamic";

/**
 * PATCH /api/properties/[id]
 *
 * Alias for `PATCH /api/plots/[id]`.
 *
 * The domain word is "property" (the thing a tenant rents a unit on), but this
 * database has always called that row a `plot`, so `/api/plots/[id]` is the real
 * handler. This route exists so the property-centric URL — which reads naturally
 * next to `properties.water_paybill_business_no` — works identically instead of
 * silently 404-ing. Both URLs run the same authorised, audited code path.
 */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return patchPlot(request, context);
}
