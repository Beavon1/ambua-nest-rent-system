import { NextRequest } from "next/server";
import { z } from "zod";
import { withViewingBookingDatabaseReady } from "@/db/bootstrap";
import { checkRateLimit, clientIpFromRequest } from "@/lib/rate-limit";
import { preflight, publicJson } from "@/lib/marketplace/cors";
import { isListingCode } from "@/lib/marketplace/constants";
import { maskPhoneForFeed } from "@/lib/marketplace/house-requests";
import { serverPhoneHmac } from "@/lib/marketplace/phone-hmac";
import {
  VIEWING_BOOKING_DESK_PHONE,
  validateViewingBookingInput,
} from "@/lib/marketplace/viewing-bookings";
import { createViewingBooking } from "@/lib/marketplace/viewing-bookings-server";

export const dynamic = "force-dynamic";

const METHODS = "POST, OPTIONS";

export async function OPTIONS(request: NextRequest) {
  return preflight(request, METHODS);
}

const schema = z.object({
  listingCode: z.string().trim().max(20),
  clientName: z.string().trim().max(120).optional().default(""),
  clientPhone: z.string().trim().max(20).optional().default(""),
  preferredDayTime: z.string().trim().max(120).optional().default(""),
  /** Honeypot — bots fill it, humans never see it. */
  website: z.string().max(0).optional(),
});

/**
 * POST /api/public/viewing-bookings — "Book Viewing" from a public listing
 * card (portal /houses and the www static bundle, CORS-locked like the other
 * public marketplace APIs).
 *
 * No viewing fee is collected and no payment details are shown or accepted:
 * the scout calls the client back to confirm. Guards: per-IP and per-phone
 * rate limits, a honeypot, Kenyan 07…/01… mobile validation, and the
 * database's one-active-booking-per-phone-per-listing partial unique index
 * (duplicate active bookings are a friendly 409, never a second row).
 */
export async function POST(request: NextRequest) {
  const ip = clientIpFromRequest(request);
  const limit = checkRateLimit({ key: "viewing-booking", limit: 10, windowMs: 10 * 60_000, identity: ip });
  if (!limit.ok) {
    return publicJson(request, { error: "Too many booking attempts. Please wait a moment and try again.", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });
  }

  const body = await request.json().catch(() => null);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    return publicJson(request, { error: parsed.error.issues[0]?.message ?? "Invalid request" }, { status: 400, methods: METHODS });
  }
  const data = parsed.data;

  if (data.website) {
    return publicJson(
      request,
      { ok: true, id: "", isBackup: false, message: "Viewing booked. The scout will call you to confirm the meeting point." },
      { status: 201, methods: METHODS }
    );
  }

  const listingCode = data.listingCode.toUpperCase();
  if (!isListingCode(listingCode)) {
    return publicJson(request, { error: "Invalid listing code." }, { status: 400, methods: METHODS });
  }

  const validated = validateViewingBookingInput({
    clientName: data.clientName,
    clientPhone: data.clientPhone,
    preferredDayTime: data.preferredDayTime,
  });
  if (!validated.ok) {
    return publicJson(request, { error: validated.error, code: validated.field === "clientPhone" ? "PHONE_INVALID" : "INVALID_INPUT", field: validated.field }, { status: 400, methods: METHODS });
  }

  const phoneHmac = serverPhoneHmac(validated.value.clientPhone);
  if (phoneHmac) {
    const phoneLimit = checkRateLimit({ key: "viewing-booking-phone", limit: 5, windowMs: 10 * 60_000, identity: phoneHmac });
    if (!phoneLimit.ok) {
      return publicJson(request, { error: "Too many booking attempts from this number. Please wait a moment, or call the desk on " + VIEWING_BOOKING_DESK_PHONE + ".", code: "RATE_LIMITED" }, { status: 429, methods: METHODS });
    }
  }

  return withViewingBookingDatabaseReady(async () => {
    const result = await createViewingBooking(
      { ...validated.value, listingCode },
      { ip, userAgent: request.headers.get("user-agent") ?? "" }
    );
    if (!result.ok) {
      return publicJson(request, { error: result.error, code: result.code }, { status: result.status, methods: METHODS });
    }
    return publicJson(
      request,
      {
        ok: true,
        id: result.booking.id,
        isBackup: result.isBackup,
        expiresAt: result.booking.expiresAt.toISOString(),
        maskedPhone: maskPhoneForFeed(result.booking.clientPhone),
        message: result.isBackup
          ? "You're on the backup list for this viewing. If the first viewer cancels, the scout will call you — or call the desk any time on " + VIEWING_BOOKING_DESK_PHONE + "."
          : "Viewing booked. The scout has been notified and will call you to confirm the meeting point. Keep the desk number " + VIEWING_BOOKING_DESK_PHONE + " handy.",
      },
      { status: 201, methods: METHODS }
    );
  });
}
