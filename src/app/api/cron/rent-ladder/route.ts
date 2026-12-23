import crypto from "crypto";
import { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { runAllLadders } from "@/lib/rent-ladder";

export const dynamic = "force-dynamic";

/**
 * For an external scheduler: a sleeping web service has no timer of its own.
 * Safe to call as often as you like, each step still runs once per tenant.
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
    return Response.json(await withDatabaseReady(() => runAllLadders()));
  } catch (error) {
    console.error("[POST /api/cron/rent-ladder] Error:", error);
    return Response.json({ error: "The run failed." }, { status: 500 });
  }
}
