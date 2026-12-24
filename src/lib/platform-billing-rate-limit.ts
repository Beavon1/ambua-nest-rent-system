/**
 * Rate limits for the platform billing HTTP surface (`/api/payments/*` and
 * `/api/webhooks/mpesa/*`). In-memory per process; pair with edge rate limiting
 * on multi-instance deployments (same small `checkRateLimit` interface).
 */
import { checkRateLimit, rateLimitResponse } from "./rate-limit";

export interface BillingRateLimitOptions {
  bucket: string;
  limit: number;
  windowMs?: number;
  /** Additional scoping key (e.g. agencyId) when authenticated. */
  scope?: string;
  ip: string;
}

export function applyBillingRateLimit(options: BillingRateLimitOptions): Response | null {
  const windowMs = options.windowMs ?? 60 * 1000;
  const result = checkRateLimit({
    key: options.bucket,
    identity: `${options.scope ? `${options.scope}:` : ""}${options.ip}`,
    limit: options.limit,
    windowMs,
  });
  return result.ok ? null : rateLimitResponse(result.retryAfterMs);
}

/** Safaricom webhook rate limit — 120/min per source IP. */
export function webhookRateLimit(ip: string, kind: string): Response | null {
  return applyBillingRateLimit({
    bucket: `platform-${kind}`,
    ip,
    limit: 120,
    windowMs: 60 * 1000,
  });
}
