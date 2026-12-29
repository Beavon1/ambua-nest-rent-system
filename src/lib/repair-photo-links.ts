/**
 * Signed links for ONE maintenance photo.
 *
 * A repair photo has to reach three parties who have no dashboard session: the
 * landlord (WhatsApp), the agency agent (push notification) and the service
 * provider (WhatsApp). Embedding a tenant/caretaker portal token in those
 * messages would hand a scoped credential to the wrong person, and embedding the
 * base64 image in a WhatsApp body is impossible.
 *
 * So the photo gets its own capability URL:
 *
 *   /api/maintenance-photos/<ticketId>/<photoId>?exp=<unix>&sig=<hmac>
 *
 * The HMAC covers the ticket id, photo id and expiry, and is signed with the
 * server's session secret. The link is therefore:
 *   • scoped — it opens exactly one photo of one ticket,
 *   • expiring — 30 days by default,
 *   • unforgeable — no secret, no link.
 *
 * When no secret is configured the helper returns "" and every caller simply
 * omits the link rather than emitting a forgeable one.
 */
import crypto from "crypto";

const DEFAULT_TTL_SECONDS = 30 * 24 * 60 * 60;

function signingSecret(): string {
  return (
    process.env.SESSION_SECRET?.trim() ||
    process.env.AUTH_SECRET?.trim() ||
    process.env.PORTAL_LINK_SECRET?.trim() ||
    ""
  );
}

/** TRUE when signed repair-photo links can be produced in this environment. */
export function repairPhotoLinksAvailable(): boolean {
  return signingSecret().length > 0;
}

function payload(ticketId: string, photoId: string, exp: number): string {
  return `${ticketId}.${photoId}.${exp}`;
}

function sign(ticketId: string, photoId: string, exp: number): string {
  const secret = signingSecret();
  if (!secret) return "";
  return crypto.createHmac("sha256", secret).update(payload(ticketId, photoId, exp)).digest("base64url");
}

/** Path (no origin) for a signed repair photo. */
export function repairPhotoPath(
  ticketId: string,
  photoId: string,
  options: { ttlSeconds?: number; now?: number } = {}
): string {
  const cleanTicket = (ticketId ?? "").trim();
  const cleanPhoto = (photoId ?? "").trim();
  if (!cleanTicket || !cleanPhoto) return "";
  const ttl = options.ttlSeconds && options.ttlSeconds > 0 ? options.ttlSeconds : DEFAULT_TTL_SECONDS;
  const exp = Math.floor((options.now ?? Date.now()) / 1000) + ttl;
  const sig = sign(cleanTicket, cleanPhoto, exp);
  if (!sig) return "";
  return `/api/maintenance-photos/${encodeURIComponent(cleanTicket)}/${encodeURIComponent(
    cleanPhoto
  )}?exp=${exp}&sig=${sig}`;
}

/** Absolute URL used in WhatsApp / push copy. "" when no secret is configured. */
export function repairPhotoUrl(
  ticketId: string,
  photoId: string,
  options: { baseUrl?: string; ttlSeconds?: number; now?: number } = {}
): string {
  const path = repairPhotoPath(ticketId, photoId, options);
  if (!path) return "";
  const base = (options.baseUrl ?? process.env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");
  return base ? `${base}${path}` : path;
}

/** Verifies the HMAC and the expiry of a repair-photo link. */
export function verifyRepairPhotoSignature(input: {
  ticketId: string;
  photoId: string;
  exp: unknown;
  sig: unknown;
  now?: number;
}): boolean {
  const secret = signingSecret();
  if (!secret) return false;
  const exp = Math.round(Number(input.exp));
  if (!Number.isFinite(exp) || exp <= 0) return false;
  if (exp < Math.floor((input.now ?? Date.now()) / 1000)) return false;
  const supplied = typeof input.sig === "string" ? input.sig.trim() : "";
  if (!supplied) return false;
  const expected = sign(input.ticketId, input.photoId, exp);
  if (!expected) return false;
  const a = Buffer.from(supplied);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
