import crypto from "crypto";
import type { NextRequest } from "next/server";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { expireStaleViewingBookings } from "@/lib/marketplace/viewing-bookings-server";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const NO_STORE = { "Cache-Control": "no-store" };

function authorized(request: NextRequest): boolean {
  const secret = process.env.VIEWING_BOOKING_CRON_SECRET?.trim() || process.env.CRON_SECRET?.trim();
  if (!secret) return process.env.NODE_ENV !== "production";
  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

/**
 * 48-hour viewing-flag expiry sweep. The public flag is derived (stale rows
 * never count), so this cron only persists the `expired` status and promotes
 * backup inquiries — lazy sweeps on the read/create paths cover the gaps
 * between cron runs.
 */
async function run(request: NextRequest) {
  if (!authorized(request)) return Response.json({ error: "Unauthorized." }, { status: 401, headers: NO_STORE });
  return withViewingBookingDatabaseReady(async () =>
    Response.json({ ok: true, expired: await expireStaleViewingBookings() }, { headers: NO_STORE })
  );
}

export async function GET(request: NextRequest) { return run(request); }
export async function POST(request: NextRequest) { return run(request); }
