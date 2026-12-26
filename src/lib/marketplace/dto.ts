import type { MarketplaceAgentRow } from "@/db/schema";

/** Authentication secrets and one-time code material never leave the server. */
type MarketplaceAuthSecret =
  | "scoutAccessCodeHash"
  | "passwordHash"
  | "registrationCodeHash";

/**
 * Agent DTO for Scout and ordinary workspace responses. Authentication secrets
 * and admin-only trust decisions never leave the server in these payloads.
 */
export type MarketplaceAgentDto = Omit<
  MarketplaceAgentRow,
  MarketplaceAuthSecret | "trustedBypass"
>;

export function marketplaceAgentDto(agent: MarketplaceAgentRow): MarketplaceAgentDto {
  const {
    scoutAccessCodeHash: _accessCodeHash,
    passwordHash: _passwordHash,
    registrationCodeHash: _registrationCodeHash,
    trustedBypass: _trustedBypass,
    ...safe
  } = agent;
  return safe;
}

/** Platform-admin evidence may include trust state, but never credential material. */
export type AdminMarketplaceAgentDto = Omit<MarketplaceAgentRow, MarketplaceAuthSecret>;

export function adminMarketplaceAgentDto(agent: MarketplaceAgentRow): AdminMarketplaceAgentDto {
  const {
    scoutAccessCodeHash: _accessCodeHash,
    passwordHash: _passwordHash,
    registrationCodeHash: _registrationCodeHash,
    ...safe
  } = agent;
  return safe;
}
