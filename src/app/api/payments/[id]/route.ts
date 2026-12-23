import { NextRequest } from "next/server";
import { POST as voidRoute } from "./void/route";

export const dynamic = "force-dynamic";

/**
 * DELETE /api/payments/[id] — kept for existing callers. Ledger money is never
 * hard-deleted any more: this voids the payment, so it needs the same
 * `{ "reason": "…" }` body and leaves the same audit trail.
 */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> }
) {
  return voidRoute(request, context);
}
