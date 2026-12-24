import crypto from "crypto";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { runPlatformBillingLifecycle } from "@/lib/platform-billing";

export const dynamic = "force-dynamic";

/**
 * POST /api/cron/platform-billing — scheduled agency billing lifecycle.
 *
 * Guarded by `CRON_SECRET` (same pattern as `/api/cron/rent-ladder`). Runs:
 *   1. stale PENDING intent sweep → EXPIRED / TIMED_OUT;
 *   2. idempotent monthly recurring invoice generation (agency + YYYY-MM);
 *   3. due / overdue / final grace reminders (SMS / WhatsApp / email hooks).
 */
export async function POST(request: NextRequest) {
  const secret = process.env.CRON_SECRET?.trim() ?? "";
  if (!secret) return Response.json({ error: "CRON_SECRET is not set." }, { status: 503 });
  const given = (request.headers.get("authorization") ?? "").replace(/^Bearer\s+/i, "");
  const digest = (value: string) => crypto.createHash("sha256").update(value).digest();
  if (!crypto.timingSafeEqual(digest(given), digest(secret))) {
    return Response.json({ error: "Not allowed." }, { status: 401 });
  }
  try {
    return Response.json(await withDatabaseReady(() => runPlatformBillingLifecycle()));
  } catch (error) {
    console.error("[POST /api/cron/platform-billing] Error:", error);
    return Response.json({ error: "The lifecycle run failed." }, { status: 500 });
  }
}
