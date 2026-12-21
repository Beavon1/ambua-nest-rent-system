/**
 * Small in-process rate limiter.
 *
 * This is intentionally dependency-free. It slows down brute-force attempts on
 * public endpoints (login, signing links) inside a single server instance. On a
 * multi-instance deployment pair it with a shared store (Redis/Upstash) or the
 * platform's edge rate limiting — the interface below is deliberately tiny so
 * that swap stays local.
 */

interface Bucket {
  hits: number[];
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 5000;

export interface RateLimitOptions {
  /** Bucket name, e.g. "login". */
  key: string;
  /** Max requests allowed inside the window. */
  limit: number;
  /** Window length in milliseconds. */
  windowMs: number;
  /** Identity used for the bucket (IP address, token, …). */
  identity: string;
}

export interface RateLimitResult {
  ok: boolean;
  remaining: number;
  retryAfterMs: number;
}

function prune(now: number) {
  if (buckets.size <= MAX_BUCKETS) return;
  for (const [key, bucket] of buckets) {
    if (bucket.hits.every((hit) => now - hit > 60 * 60 * 1000)) {
      buckets.delete(key);
    }
  }
}

export function checkRateLimit(options: RateLimitOptions): RateLimitResult {
  const now = Date.now();
  const bucketKey = `${options.key}:${options.identity}`;
  const windowStart = now - options.windowMs;

  prune(now);

  const bucket = buckets.get(bucketKey) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((hit) => hit > windowStart);

  if (bucket.hits.length >= options.limit) {
    const oldest = bucket.hits[0] ?? now;
    buckets.set(bucketKey, bucket);
    return {
      ok: false,
      remaining: 0,
      retryAfterMs: Math.max(1000, options.windowMs - (now - oldest)),
    };
  }

  bucket.hits.push(now);
  buckets.set(bucketKey, bucket);

  return {
    ok: true,
    remaining: Math.max(0, options.limit - bucket.hits.length),
    retryAfterMs: 0,
  };
}

/**
 * Checks whether an identity has reached the failed-attempt limit WITHOUT
 * consuming a slot. Pair with `recordRateLimitFailure` on auth/token errors
 * and `clearRateLimitFailures` after a legitimate login.
 */
export function checkFailureRateLimit(options: RateLimitOptions): RateLimitResult {
  const now = Date.now();
  const bucketKey = `fail:${options.key}:${options.identity}`;
  const windowStart = now - options.windowMs;

  prune(now);

  const bucket = buckets.get(bucketKey);
  if (!bucket) {
    return { ok: true, remaining: options.limit, retryAfterMs: 0 };
  }
  bucket.hits = bucket.hits.filter((hit) => hit > windowStart);
  buckets.set(bucketKey, bucket);

  if (bucket.hits.length >= options.limit) {
    const oldest = bucket.hits[0] ?? now;
    return {
      ok: false,
      remaining: 0,
      retryAfterMs: Math.max(1000, options.windowMs - (now - oldest)),
    };
  }

  return {
    ok: true,
    remaining: Math.max(0, options.limit - bucket.hits.length),
    retryAfterMs: 0,
  };
}

/** Records one failed attempt (invalid password, unknown/revoked token, etc.). */
export function recordRateLimitFailure(
  options: Pick<RateLimitOptions, "key" | "windowMs" | "identity">
): void {
  const now = Date.now();
  const bucketKey = `fail:${options.key}:${options.identity}`;
  const windowStart = now - options.windowMs;

  prune(now);

  const bucket = buckets.get(bucketKey) ?? { hits: [] };
  bucket.hits = bucket.hits.filter((hit) => hit > windowStart);
  bucket.hits.push(now);
  buckets.set(bucketKey, bucket);
}

/** Clears failed attempts for an identity (e.g. after successful sign-in). */
export function clearRateLimitFailures(key: string, identity: string): void {
  buckets.delete(`fail:${key}:${identity}`);
}

export function rateLimitResponse(retryAfterMs: number): Response {
  const seconds = Math.max(1, Math.ceil(retryAfterMs / 1000));
  return Response.json(
    {
      error: "Too many attempts. Please wait a moment and try again.",
      code: "RATE_LIMITED",
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(seconds),
        "Cache-Control": "no-store",
      },
    }
  );
}

export function clientIpFromRequest(request: {
  headers: { get(name: string): string | null };
}): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const first = forwarded.split(",")[0]?.trim();
    if (first) return first;
  }
  const realIp = request.headers.get("x-real-ip");
  if (realIp) return realIp.trim();
  return "unknown";
}
