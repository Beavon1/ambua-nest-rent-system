import crypto from "crypto";
import type { NextRequest } from "next/server";
import { withHouseAlertDatabaseReady } from "@/db/bootstrap";
import { runHouseAlertWorker } from "@/lib/marketplace/house-alert-worker";

export const dynamic = "force-dynamic";
export const maxDuration = 300;
const NO_STORE = { "Cache-Control": "no-store" };

function authorized(request: NextRequest): boolean {
  const secret = process.env.HOUSE_ALERT_CRON_SECRET?.trim() || process.env.CRON_SECRET?.trim();
  if (!secret) return process.env.NODE_ENV !== "production";
  const given = request.headers.get("authorization") ?? "";
  const expected = `Bearer ${secret}`;
  return given.length === expected.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(expected));
}

async function run(request: NextRequest) {
  if (!authorized(request)) return Response.json({ error: "Unauthorized." }, { status: 401, headers: NO_STORE });
  return withHouseAlertDatabaseReady(async () => Response.json({ ok: true, ...await runHouseAlertWorker(25) }, { headers: NO_STORE }));
}

export async function GET(request: NextRequest) { return run(request); }
export async function POST(request: NextRequest) { return run(request); }
