import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { houseRequests } from "@/db/schema";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { canonicalArea, isListingCode } from "@/lib/marketplace/constants";
import { normalizeUnitTypeInput } from "@/lib/marketplace/filters";
import { newId } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

const METHODS = "POST, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

const schema = z.object({
  clientName: z.string().trim().max(120).optional().default(""),
  clientPhone: z.string().trim().min(9).max(20),
  unitType: z.string().trim().max(40).optional().default(""),
  preferredAreas: z.array(z.string().trim().max(40)).max(12).optional().default([]),
  maxBudgetKes: z.coerce.number().int().min(0).max(5_000_000).optional().default(0),
  notes: z.string().trim().max(1000).optional().default(""),
  /** Set by the "Is this still available?" button. */
  listingCode: z.string().trim().max(20).optional().default(""),
  /** Honeypot — bots fill it, humans never see it. */
  website: z.string().max(0).optional(),
});

/**
 * POST /api/public/house-requests — "I am looking for…" and
 * "Is ANR-ELD-001 still available?" from the public feed.
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({ key: "house-request", limit: 10, windowMs: 10 * 60_000, identity: ip });
  if (!limit.ok) return publicJson(request, { error: "Too many requests. Try again shortly.", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return publicJson(request, { error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400, methods: METHODS });
  }
  const data = parsed.data;
  const phone = normalizeKenyanPhone(data.clientPhone);
  if (!phone) return publicJson(request, { error: "Enter a valid Kenyan phone number (07XX XXX XXX)." }, { status: 400, methods: METHODS });

  const areas = [...new Set(data.preferredAreas.map((value) => canonicalArea(value)).filter(Boolean))] as string[];
  const unitType = normalizeUnitTypeInput(data.unitType);
  const listingCode = data.listingCode.toUpperCase();
  if (data.listingCode && !isListingCode(listingCode)) {
    return publicJson(request, { error: "Invalid listing code." }, { status: 400, methods: METHODS });
  }
  if (!listingCode && !unitType && !areas.length && !data.maxBudgetKes && !data.notes) {
    return publicJson(request, { error: "Tell us what you are looking for (unit type, area or budget)." }, { status: 400, methods: METHODS });
  }

  return withDatabaseReady(async () => {
    const id = newId("hreq");
    await db.insert(houseRequests).values({
      id,
      clientName: sanitizePlainLine(data.clientName, 120),
      clientPhone: phone,
      unitType,
      preferredAreas: areas,
      maxBudgetKes: data.maxBudgetKes,
      notes: sanitizeMultilineText(data.notes, 1000),
      source: listingCode ? "availability_check" : "web",
      listingCode,
      status: "open",
    });
    return publicJson(request, { ok: true, id, message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp." }, { status: 201, methods: METHODS });
  });
}
