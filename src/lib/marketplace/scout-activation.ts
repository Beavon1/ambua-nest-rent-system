import crypto from "crypto";
import { and, eq, gt } from "drizzle-orm";
import { db } from "@/db";
import { marketplaceAgents } from "@/db/schema";
import type { MarketplaceAgentRow } from "@/db/schema";
import { SCOUT_DESK_PHONE } from "./scout-desk";

/**
 * One-time scout activation links.
 *
 * Replaces the 6-digit SMS/WhatsApp registration OTP with a signed link that
 * costs nothing to deliver: the Ambua Nest Realty desk copies it from the admin
 * console and sends it to the scout. Only the SHA-256 of the raw token is ever
 * stored; the raw token exists in the admin response and the link itself.
 */

/** Public desk line shown to scouts whose account is not yet activated. */
export { SCOUT_DESK_PHONE } from "./scout-desk";

export const SCOUT_ACTIVATION_TTL_MS = 24 * 60 * 60 * 1000;

export function generateScoutActivationToken(): string {
  return crypto.randomBytes(32).toString("hex");
}

export function hashScoutActivationToken(raw: string): string {
  return crypto.createHash("sha256").update((raw ?? "").trim()).digest("hex");
}

/** Shape check before touching the database: 64 lowercase hex characters. */
export function isWellFormedScoutActivationToken(raw: string): boolean {
  return /^[a-f0-9]{64}$/.test(raw);
}

export function scoutActivationUrl(baseUrl: string, rawToken: string): string {
  const base = baseUrl.replace(/\/+$/, "");
  return `${base}/scout/activate/${rawToken}`;
}

/**
 * Mints a fresh token for a scout and replaces any previous one, so only the
 * most recent link can ever work. Returns the raw token exactly once.
 */
export async function issueScoutActivation(input: {
  agent: Pick<MarketplaceAgentRow, "id" | "accountType">;
  baseUrl: string;
  now?: Date;
}): Promise<{ token: string; url: string; expiresAt: Date }> {
  if (input.agent.accountType !== "scout_only") {
    throw new Error("Activation links apply only to scout_only profiles");
  }
  const now = input.now ?? new Date();
  const token = generateScoutActivationToken();
  const expiresAt = new Date(now.getTime() + SCOUT_ACTIVATION_TTL_MS);
  await db
    .update(marketplaceAgents)
    .set({
      activationTokenHash: hashScoutActivationToken(token),
      activationExpiresAt: expiresAt,
      updatedAt: now,
    })
    .where(eq(marketplaceAgents.id, input.agent.id));
  return { token, url: scoutActivationUrl(input.baseUrl, token), expiresAt };
}

/**
 * Atomically consumes a token. The single UPDATE only matches while the hash is
 * still stored and unexpired, so two concurrent submissions cannot both win.
 * Returns the activated agent id, or null when the link is invalid, expired,
 * already used, or superseded by a newer link.
 */
export async function consumeScoutActivation(
  rawToken: string,
  now: Date = new Date()
): Promise<{ agentId: string; agencyId: string } | null> {
  if (!isWellFormedScoutActivationToken(rawToken)) return null;
  const hash = hashScoutActivationToken(rawToken);
  const [row] = await db
    .update(marketplaceAgents)
    .set({
      phoneVerifiedAt: now,
      activationTokenHash: null,
      activationExpiresAt: null,
      updatedAt: now,
    })
    .where(
      and(
        eq(marketplaceAgents.activationTokenHash, hash),
        gt(marketplaceAgents.activationExpiresAt, now),
        eq(marketplaceAgents.accountType, "scout_only")
      )
    )
    .returning({ id: marketplaceAgents.id, agencyId: marketplaceAgents.agencyId });
  return row ? { agentId: row.id, agencyId: row.agencyId } : null;
}

export const SCOUT_ACTIVATION_INVALID_MESSAGE =
  `This activation link is invalid, has expired, or was already used. Call Ambua Nest Realty on ${SCOUT_DESK_PHONE} for a new link.`;
