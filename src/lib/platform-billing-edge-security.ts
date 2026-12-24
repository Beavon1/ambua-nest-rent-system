/**
 * Edge-safe security helpers — no Node builtins, imported by `middleware.ts`
 * and by the Node-side `platform-billing-security.ts`.
 *
 * CORS is locked to the two official Ambua Nest Realty browser origins; the
 * Safaricom callback IP allowlist and the billing kill switch are env-driven
 * and enforced at the edge before any route handler runs.
 */

export const ALLOWED_CORS_ORIGINS = [
  "https://portal.ambuanestrealty.co.ke",
  "https://www.ambuanestrealty.co.ke",
] as const;

/** True when the billing kill switch is engaged (`MPESA_BILLING_KILL_SWITCH`). */
export function isBillingKillSwitch(
  env: Record<string, string | undefined> = process.env
): boolean {
  const value = (env.MPESA_BILLING_KILL_SWITCH ?? "").trim().toLowerCase();
  return value === "true" || value === "1" || value === "yes" || value === "on" || value === "paused";
}

export function isAllowedOrigin(origin: string | null | undefined): boolean {
  const clean = (origin ?? "").trim().toLowerCase().replace(/\/+$/, "");
  if (!clean) return false;
  return (ALLOWED_CORS_ORIGINS as readonly string[]).includes(clean);
}

/** Returns CORS headers only for explicitly allowed origins. */
export function corsHeadersForOrigin(origin: string | null | undefined): Record<string, string> {
  if (!isAllowedOrigin(origin)) return {};
  return {
    "Access-Control-Allow-Origin": (origin ?? "").trim().replace(/\/+$/, ""),
    "Access-Control-Allow-Methods": "GET, POST, PUT, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Idempotency-Key, Authorization",
    "Access-Control-Allow-Credentials": "true",
    "Access-Control-Max-Age": "600",
    Vary: "Origin",
  };
}

function ipv4ToInt(value: string): number | null {
  const parts = value.trim().split(".");
  if (parts.length !== 4) return null;
  let result = 0;
  for (const part of parts) {
    if (!/^\d{1,3}$/.test(part)) return null;
    const octet = Number(part);
    if (octet < 0 || octet > 255) return null;
    result = result * 256 + octet;
  }
  return result;
}

/** Pure IPv4 / CIDR / exact-host match used at the edge (no Node imports). */
export function edgeIpAllowed(
  ip: string | null | undefined,
  allowlistRaw: string | undefined
): boolean {
  const entries = (allowlistRaw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter(Boolean);
  if (entries.length === 0) return true;
  const clean = (ip ?? "").trim().replace(/^::ffff:/, "");
  if (!clean) return false;
  const ipInt = ipv4ToInt(clean);
  if (ipInt === null) return entries.some((entry) => entry === clean);
  for (const entry of entries) {
    const [base, prefixRaw] = entry.split("/");
    const baseInt = ipv4ToInt(base);
    if (baseInt === null) continue;
    const prefix = prefixRaw === undefined ? 32 : Number(prefixRaw);
    if (!Number.isInteger(prefix) || prefix < 0 || prefix > 32) continue;
    if (prefix === 0) return true;
    const mask = prefix === 32 ? 0xffffffff : (~0 << (32 - prefix)) >>> 0;
    if ((ipInt & mask) === (baseInt & mask)) return true;
  }
  return false;
}
