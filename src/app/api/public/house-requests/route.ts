import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { houseRequests } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { canonicalArea, isListingCode } from "@/lib/marketplace/constants";
import { normalizeUnitTypeInput } from "@/lib/marketplace/filters";
import { maskPhoneForFeed, parseShorthandBudgetKes } from "@/lib/marketplace/house-requests";
import { serverPhoneHmac } from "@/lib/marketplace/phone-hmac";
import {
  categoryFromStorageUnitType,
  normalizeUnitCategory,
  toStorageUnitType,
} from "@/lib/marketplace/unit-categories";
import { newId } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

const METHODS = "POST, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

const schema = z.object({
  clientName: z.string().trim().max(120).optional().default(""),
  clientPhone: z.string().trim().min(9).max(20),
  // Legacy storage value or expanded category (BEDSITTER, STUDIO, 1BR…4BR,
  // OWN_COMPOUND, SHOP, OTHER) — normalized server-side either way.
  unitType: z.string().trim().max(40).optional().default(""),
  unitCategory: z.string().trim().max(40).optional().default(""),
  category: z.string().trim().max(40).optional().default(""),
  preferredAreas: z.array(z.string().trim().max(40)).max(12).optional().default([]),
  estate: z.string().trim().max(40).optional().default(""),
  area: z.string().trim().max(40).optional().default(""),
  // Budget accepts plain KES or shorthand ("8k", "15k", "KES 12,000").
  maxBudgetKes: z.union([z.number(), z.string().trim().max(24)]).optional().default(0),
  budget: z.union([z.number(), z.string().trim().max(24)]).optional(),
  budgetKes: z.union([z.number(), z.string().trim().max(24)]).optional(),
  notes: z.string().trim().max(1000).optional().default(""),
  /** Set by the "Is this still available?" button. */
  listingCode: z.string().trim().max(20).optional().default(""),
  idempotencyKey: z.string().trim().max(80).optional().default(""),
  /** Honeypot — bots fill it, humans never see it. */
  website: z.string().max(0).optional(),
});

/**
 * POST /api/public/house-requests — "I am looking for…" and
 * "Is ANR-ELD-001 still available?" from the public feed (www embed, CORS).
 *
 * Hardened like the portal route (growth spec §0/§1): per-IP + per-phone-HMAC
 * rate limits, honeypot, idempotency keys, HMAC-only phone fingerprint in
 * audit logs, shorthand budgets and expanded unit categories. The raw phone
 * is stored for agent follow-up (existing behaviour) but never echoed back —
 * responses carry only the masked phone.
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

  // Honeypot: silently accept so bots learn nothing.
  if (data.website) {
    return publicJson(
      request,
      { ok: true, id: "", message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp." },
      { status: 201, methods: METHODS }
    );
  }

  const phone = normalizeKenyanPhone(data.clientPhone);
  if (!phone) return publicJson(request, { error: "Enter a valid Kenyan phone number (07XX XXX XXX)." }, { status: 400, methods: METHODS });

  const phoneHmac = serverPhoneHmac(phone);
  if (phoneHmac) {
    const phoneLimit = checkRateLimit({ key: "house-request-phone", limit: 5, windowMs: 10 * 60_000, identity: phoneHmac });
    if (!phoneLimit.ok) return publicJson(request, { error: "Too many requests. Try again shortly.", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });
  }

  const rawIdempotencyKey =
    request.headers.get("idempotency-key") ?? (data.idempotencyKey || "");
  const idempotencyKey = rawIdempotencyKey.trim().replace(/[^A-Za-z0-9_-]/g, "").slice(0, 80);

  const budgetKes =
    parseShorthandBudgetKes(data.budget) ||
    parseShorthandBudgetKes(data.budgetKes) ||
    parseShorthandBudgetKes(data.maxBudgetKes);
  const unitType = normalizeUnitTypeInput(data.unitType);
  const unitCategory =
    normalizeUnitCategory(data.unitCategory || data.category) || categoryFromStorageUnitType(unitType);
  const storageUnitType = unitType || (unitCategory ? toStorageUnitType(unitCategory) : "");

  const estateArea = canonicalArea(data.estate) ?? canonicalArea(data.area) ?? "";
  const areas = [...new Set([estateArea, ...data.preferredAreas.map((value) => canonicalArea(value) ?? "")].filter(Boolean))] as string[];
  const listingCode = data.listingCode.toUpperCase();
  if (data.listingCode && !isListingCode(listingCode)) {
    return publicJson(request, { error: "Invalid listing code." }, { status: 400, methods: METHODS });
  }
  if (!listingCode && !storageUnitType && !areas.length && !budgetKes && !data.notes) {
    return publicJson(request, { error: "Tell us what you are looking for (unit type, area or budget)." }, { status: 400, methods: METHODS });
  }

  const expiresAt = new Date(Date.now() + 30 * 86_400_000);

  return withDatabaseReady(async () => {
    if (idempotencyKey) {
      const [existing] = await db
        .select()
        .from(houseRequests)
        .where(eq(houseRequests.idempotencyKey, idempotencyKey))
        .limit(1);
      if (existing) {
        return publicJson(
          request,
          {
            ok: true,
            id: existing.id,
            maskedPhone: maskPhoneForFeed(existing.requesterPhone || existing.clientPhone),
            idempotentReplay: true,
            message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp.",
          },
          { status: 200, methods: METHODS }
        );
      }
    }

    const id = newId("hreq");
    try {
      await db.insert(houseRequests).values({
        id,
        clientName: sanitizePlainLine(data.clientName, 120),
        clientPhone: phone,
        phoneHmac,
        unitType: storageUnitType,
        unitCategory,
        estate: areas[0] ?? "",
        budgetKes,
        expiresAt,
        idempotencyKey,
        preferredAreas: areas,
        maxBudgetKes: budgetKes,
        notes: sanitizeMultilineText(data.notes, 1000),
        source: listingCode ? "availability_check" : "web",
        listingCode,
        status: "open",
      });
    } catch (error) {
      if (idempotencyKey && (error as { code?: string })?.code === "23505") {
        const [existing] = await db
          .select({ id: houseRequests.id })
          .from(houseRequests)
          .where(eq(houseRequests.idempotencyKey, idempotencyKey))
          .limit(1);
        if (existing) {
          return publicJson(
            request,
            { ok: true, id: existing.id, idempotentReplay: true, message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp." },
            { status: 200, methods: METHODS }
          );
        }
      }
      throw error;
    }

    // Append-only audit (masked phone + HMAC prefix only, never the raw number).
    try {
      await writeAuditLog({
        agencyId: "",
        actorRole: "public",
        actorName: "House request (public web)",
        actorPortal: "public",
        action: "house_request.create",
        entityType: "house_request",
        entityId: id,
        summary: `${unitCategory || storageUnitType || "House request"} in ${areas[0] ?? "Eldoret"} — budget KES ${budgetKes}`,
        after: {
          estate: areas[0] ?? "",
          unitCategory,
          budgetKes,
          expiresAt: expiresAt.toISOString(),
          maskedPhone: maskPhoneForFeed(phone),
          phoneHmacRef: phoneHmac.slice(0, 10),
        },
        ip,
        userAgent: request.headers.get("user-agent") ?? "",
      });
    } catch (auditError) {
      console.error("house_request.create audit failed", auditError);
    }

    return publicJson(
      request,
      {
        ok: true,
        id,
        maskedPhone: maskPhoneForFeed(phone),
        estate: areas[0] ?? "",
        unitCategory,
        budgetKes,
        expiresAt: expiresAt.toISOString(),
        message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp.",
      },
      { status: 201, methods: METHODS }
    );
  });
}
