/** Server-only scout onboarding, sign-in and profile lookups. */
import crypto from "crypto";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { marketplaceAgents, type MarketplaceAgentRow } from "@/db/schema";
import { resolvePrimaryAgencyId, type ActorContext } from "@/lib/rbac";
import { createSession, sha256, type ResolvedSession } from "@/lib/session";
import { resolveMarketplaceActor } from "./server";
import { marketplaceAgentDto, type MarketplaceAgentDto } from "./dto";

export function hashScoutAccessCode(raw: string): string {
  return sha256(raw.trim().toUpperCase());
}

export function generateScoutAccessCode(): string {
  return `ANR-S-${crypto.randomBytes(8).toString("hex").toUpperCase()}`;
}

/** The plaintext code is returned once; only its hash is persisted. */
export async function rotateScoutAccessCode(agentId: string): Promise<string> {
  const code = generateScoutAccessCode();
  await db
    .update(marketplaceAgents)
    .set({ scoutAccessCodeHash: hashScoutAccessCode(code), updatedAt: new Date() })
    .where(eq(marketplaceAgents.id, agentId));
  return code;
}

export function verifyScoutAccessCode(agent: MarketplaceAgentRow, raw: string): boolean {
  const expected = agent.scoutAccessCodeHash;
  if (!expected || !raw.trim()) return false;
  const actual = hashScoutAccessCode(raw);
  const left = Buffer.from(expected);
  const right = Buffer.from(actual);
  return left.length === right.length && crypto.timingSafeEqual(left, right);
}

/** Public DTO never includes the access-code hash or trusted-bypass internals. */
export function scoutAgentDto(agent: MarketplaceAgentRow): MarketplaceAgentDto {
  return marketplaceAgentDto(agent);
}

export async function findScoutAgentById(id: string, agencyId?: string): Promise<MarketplaceAgentRow | null> {
  const [agent] = await db
    .select()
    .from(marketplaceAgents)
    .where(and(eq(marketplaceAgents.id, id), ...(agencyId ? [eq(marketplaceAgents.agencyId, agencyId)] : [])))
    .limit(1);
  return agent?.accountType === "scout_only" ? agent : null;
}

/** Used by Server Components; unlike actor resolution this does not need a Request. */
export async function findScoutProfileForSession(session: ResolvedSession): Promise<MarketplaceAgentRow | null> {
  const [agent] = await db
    .select()
    .from(marketplaceAgents)
    .where(
      session.role === "scout_only"
        ? and(eq(marketplaceAgents.id, session.userId), eq(marketplaceAgents.agencyId, session.agencyId))
        : and(eq(marketplaceAgents.agencyId, session.agencyId), eq(marketplaceAgents.userId, session.userId ?? ""))
    )
    .limit(1);
  return agent?.accountType === "scout_only" ? agent : null;
}

export async function resolveScoutAgentForActor(actor: ActorContext): Promise<MarketplaceAgentRow | null> {
  const resolved = await resolveMarketplaceActor(actor);
  return resolved.agent?.accountType === "scout_only" ? resolved.agent : null;
}

export async function createScoutSession(agent: MarketplaceAgentRow, meta?: { userAgent?: string; ip?: string }) {
  return createSession(
    {
      role: "scout_only",
      agencyId: agent.agencyId,
      userId: agent.id,
      actorName: agent.fullName,
    },
    meta
  );
}

export async function primaryAgencyForScout(): Promise<string> {
  return resolvePrimaryAgencyId();
}
