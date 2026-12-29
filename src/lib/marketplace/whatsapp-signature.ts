/**
 * Meta webhook signature check (`X-Hub-Signature-256`), dependency-free so it
 * is unit-testable and shared by every WhatsApp entry point.
 */
import crypto from "crypto";
import { normalizeVerifyToken } from "../whatsapp-verify";

export function computeHubSignature(rawBody: string | Buffer, appSecret: string): string {
  return "sha256=" + crypto.createHmac("sha256", appSecret).update(rawBody).digest("hex");
}

/**
 * Constant-time comparison. Fails closed: an empty secret or a missing /
 * malformed header is never accepted.
 */
export function verifyHubSignature(
  rawBody: string | Buffer,
  header: string | null | undefined,
  appSecret: string | null | undefined
): boolean {
  const secret = (appSecret ?? "").trim();
  const provided = (header ?? "").trim();
  if (!secret || !provided.startsWith("sha256=")) return false;
  const expected = computeHubSignature(rawBody, secret);
  const a = Buffer.from(provided);
  const b = Buffer.from(expected);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Meta's GET verification handshake.
 *
 * Kept for callers that only have one token in hand; it normalises both sides
 * exactly like `evaluateVerifyHandshake()` (Unicode NFKC, invisible whitespace,
 * wrapping quotes) so the two helpers can never disagree.
 */
export function verifyWebhookChallenge(
  params: { get(name: string): string | null },
  verifyToken: string | null | undefined
): { ok: true; challenge: string } | { ok: false } {
  const mode = (params.get("hub.mode") ?? "").trim();
  const token = normalizeVerifyToken(params.get("hub.verify_token"));
  const challenge = params.get("hub.challenge") ?? "";
  const expected = normalizeVerifyToken(verifyToken);
  if (mode !== "subscribe" || !expected || !challenge) return { ok: false };
  const a = Buffer.from(token);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return { ok: false };
  return { ok: true, challenge };
}
