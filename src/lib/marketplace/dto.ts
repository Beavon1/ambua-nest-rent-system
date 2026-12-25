import type { MarketplaceAgentRow } from "@/db/schema";

/**
 * Agent DTO for Scout and ordinary workspace responses. Authentication secrets
 * and admin-only trust decisions never leave the server in these payloads.
 */
export type MarketplaceAgentDto = Omit<MarketplaceAgentRow, "scoutAccessCodeHash" | "trustedBypass">;

export function marketplaceAgentDto(agent: MarketplaceAgentRow): MarketplaceAgentDto {
  const { scoutAccessCodeHash: _accessCodeHash, trustedBypass: _trustedBypass, ...safe } = agent;
  return safe;
}

/** Platform-admin evidence may include trust state, but never the code hash. */
export type AdminMarketplaceAgentDto = Omit<MarketplaceAgentRow, "scoutAccessCodeHash">;

export function adminMarketplaceAgentDto(agent: MarketplaceAgentRow): AdminMarketplaceAgentDto {
  const { scoutAccessCodeHash: _accessCodeHash, ...safe } = agent;
  return safe;
}
