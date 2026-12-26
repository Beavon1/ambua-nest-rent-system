import { eq } from "drizzle-orm";
import { NextRequest } from "next/server";
import { z } from "zod";
import { withHouseAlertDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { houseRequests } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { normalizeKenyanPhone } from "@/lib/phone";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { ALL_AREAS_SELECTION, canonicalArea, isAllAreasSelection, isListingCode } from "@/lib/marketplace/constants";
import { normalizeUnitTypeInput } from "@/lib/marketplace/filters";
import { maskPhoneForFeed, parseShorthandBudgetKes } from "@/lib/marketplace/house-requests";
import { serverPhoneHmac } from "@/lib/marketplace/phone-hmac";
import {
  categoryFromStorageUnitType,
  normalizeUnitCategory,
  toStorageUnitType,
} from "@/lib/marketplace/unit-categories";
import { newId } from "@/lib/marketplace/server";
import { containsSingleRoom, HOUSE_ALERT_MAX_AREAS, houseAlertInputFields, houseAlertOptInRequested, normalizeHouseAlertAreas, normalizeHouseAlertPreferences, normalizeHouseAlertTags } from "@/lib/marketplace/house-alerts";
import { houseRequestIdempotencyKey, replayHouseAlertConsentSafely, saveHouseAlertConsentSafely } from "@/lib/marketplace/house-alert-server";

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
  /**
   * The request form's chip state: canonical area labels, or `["all"]` for
   * All Eldoret Areas. `preferredAreas` stays accepted as the legacy alias.
   */
  selectedAreas: z.array(z.string().trim().max(40)).max(HOUSE_ALERT_MAX_AREAS).optional(),
  preferredAreas: z.array(z.string().trim().max(40)).max(HOUSE_ALERT_MAX_AREAS).optional().default([]),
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
  const idempotencyKey = houseRequestIdempotencyKey(rawIdempotencyKey, phoneHmac);

  const budgetKes =
    parseShorthandBudgetKes(data.budget) ||
    parseShorthandBudgetKes(data.budgetKes) ||
    parseShorthandBudgetKes(data.maxBudgetKes);
  if (containsSingleRoom([data.unitType, data.unitCategory, data.category])) {
    return publicJson(request, { error: "Single rooms are not supported. Choose Bedsitter, 1–5 Bedroom, Own Compound or Commercial Shop.", code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400, methods: METHODS });
  }
  const fields = houseAlertInputFields(body);
  const explicitTags = fields.tags !== undefined ? fields.tags : fields.nestedTags;
  const tags = normalizeHouseAlertTags(explicitTags);
  if (!tags.ok) return publicJson(request, { error: tags.error, code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400, methods: METHODS });
  const unitType = normalizeUnitTypeInput(data.unitType);
  const unitCategory = normalizeUnitCategory(data.unitCategory || data.category || data.unitType) || categoryFromStorageUnitType(unitType) || (tags.tags[0] ? normalizeUnitCategory(tags.tags[0]) : "");
  const storageUnitType = unitType || (unitCategory ? toStorageUnitType(unitCategory) : "");
  const suppliedUnit = data.unitType || data.unitCategory || data.category;
  if (suppliedUnit && !unitCategory && !storageUnitType) {
    return publicJson(request, { error: "Choose a supported unit type. Single rooms are not supported.", code: "UNIT_TYPE_NOT_ALLOWED" }, { status: 400, methods: METHODS });
  }

  const estateArea = canonicalArea(data.estate) || canonicalArea(data.area) || "";
  // `area`/`estate` may themselves carry the All-Areas spelling for older
  // clients; it is a selection, not an unknown estate.
  const areaSentinel = [data.estate, data.area].some((value) => isAllAreasSelection(value));
  const hasSelection = Boolean(data.selectedAreas?.length) || areaSentinel;
  const areaInput = normalizeHouseAlertAreas(body, [
    ...(data.selectedAreas ?? []),
    ...(areaSentinel ? [ALL_AREAS_SELECTION] : []),
    ...(hasSelection ? [] : [estateArea, ...data.preferredAreas]),
  ]);
  const areas = areaInput.areas;
  /** Exactly what gets stored: `["all"]` or the canonical area labels. */
  const selectedAreas = areaInput.all ? [ALL_AREAS_SELECTION] : areas;
  const opted = houseAlertOptInRequested(body);
  const unknownEstate = [data.estate, data.area].find(
    (value) => value && !canonicalArea(value) && !isAllAreasSelection(value),
  );
  if (opted && (areaInput.invalid.length || unknownEstate)) return publicJson(request, { error: `Unknown Eldoret area/corridor: ${areaInput.invalid[0] || unknownEstate}.` }, { status: 400, methods: METHODS });
  const alerts = normalizeHouseAlertPreferences(body, {
    unitCategory, unitType, preferredAreas: areas, allAreas: areaInput.all, budget: budgetKes,
  });
  if (!alerts.ok) return publicJson(request, { error: alerts.error, code: "ALERT_PREFERENCES_INVALID" }, { status: 400, methods: METHODS });
  const listingCode = data.listingCode.toUpperCase();
  if (data.listingCode && !isListingCode(listingCode)) {
    return publicJson(request, { error: "Invalid listing code." }, { status: 400, methods: METHODS });
  }
  if (!listingCode && !storageUnitType && !areas.length && !areaInput.all && !budgetKes && !data.notes) {
    return publicJson(request, { error: "Tell us what you are looking for (unit type, area or budget)." }, { status: 400, methods: METHODS });
  }

  const expiresAt = new Date(Date.now() + 30 * 86_400_000);

  return withHouseAlertDatabaseReady(async () => {
    if (idempotencyKey) {
      const [existing] = await db
        .select()
        .from(houseRequests)
        .where(eq(houseRequests.idempotencyKey, idempotencyKey))
        .limit(1);
      if (existing) {
        const consent = await replayHouseAlertConsentSafely(existing);
        return publicJson(
          request,
          {
            ok: true,
            id: existing.id,
            maskedPhone: maskPhoneForFeed(existing.requesterPhone || existing.clientPhone),
            idempotentReplay: true,
            ...(consent ? { alertToken: consent.token, alertManageUrl: consent.manageUrl } : existing.alertOptIn ? { alertRegistrationPending: true } : {}),
            message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp.",
          },
          { status: 200, methods: METHODS }
        );
      }
    }

    const id = newId("hreq");
    try {
      await db.transaction(async (tx) => {
        await tx.insert(houseRequests).values({
          id, clientName: sanitizePlainLine(data.clientName, 120), clientPhone: phone, requesterPhone: phone,
          phoneHmac, unitType: storageUnitType, unitCategory, estate: areas[0] ?? "", area: areas[0] ?? "",
          budgetKes, expiresAt, idempotencyKey, preferredAreas: selectedAreas, maxBudgetKes: budgetKes, budgetMaxKes: budgetKes,
          notes: sanitizeMultilineText(data.notes, 1000), source: listingCode ? "availability_check" : "web",
          listingCode, status: "open", ...alerts.data,
        });
      });
    } catch (error) {
      if (idempotencyKey && ((error as { code?: string })?.code === "23505" || (error as { cause?: { code?: string } })?.cause?.code === "23505")) {
        const [existing] = await db.select().from(houseRequests).where(eq(houseRequests.idempotencyKey, idempotencyKey)).limit(1);
        if (existing) {
          const replay = await replayHouseAlertConsentSafely(existing);
          return publicJson(request, { ok: true, id: existing.id, idempotentReplay: true, ...(replay ? { alertToken: replay.token, alertManageUrl: replay.manageUrl } : existing.alertOptIn ? { alertRegistrationPending: true } : {}), message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp." }, { status: 200, methods: METHODS });
        }
      }
      throw error;
    }

    // The request is already committed. A provider/key/consent failure must never roll it back.
    const consent = alerts.data.alertOptIn
      ? await saveHouseAlertConsentSafely({ phone, requestId: id, channels: alerts.data.alertChannels })
      : null;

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
        selectedAreas,
        unitCategory,
        budgetKes,
        expiresAt: expiresAt.toISOString(),
        ...(consent ? { alertToken: consent.token, alertManageUrl: consent.manageUrl } : alerts.data.alertOptIn ? { alertRegistrationPending: true } : {}),
        message: "Request received. A verified Ambua Nest Realty agent will contact you on WhatsApp.",
      },
      { status: 201, methods: METHODS }
    );
  });
}
