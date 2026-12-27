import type { MarketplaceAgentRow } from "@/db/schema";

/** Authentication secrets and one-time code material never leave the server. */
type MarketplaceAuthSecret =
  | "scoutAccessCodeHash"
  | "passwordHash"
  | "registrationCodeHash"
  | "activationTokenHash";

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
    activationTokenHash: _activationTokenHash,
    trustedBypass: _trustedBypass,
    ...safe
  } = agent;
  return safe;
}

/**
 * Strips every raw contact number from a listing DTO for the verified-scout
 * discover feed (growth spec §2). Owner/landlord call & WhatsApp numbers are
 * private: scout-shared listings carry names/handles only. Pure — unit
 * tested — and applied server-side; clients never receive the numbers.
 */
export function redactDiscoverContacts<T extends { agent: Record<string, unknown> }>(listing: T): T {
  const agent: Record<string, unknown> = { ...(listing.agent ?? {}) };
  delete agent.phone;
  delete agent.whatsappPhone;
  delete agent.callPhone;
  delete agent.whatsapp;
  const clone: Record<string, unknown> = { ...(listing as Record<string, unknown>), agent };
  delete clone.callPhone;
  delete clone.whatsappPhone;
  return clone as T;
}

/** Platform-admin evidence may include trust state, but never credential material. */
export type AdminMarketplaceAgentDto = Omit<MarketplaceAgentRow, MarketplaceAuthSecret>;

export function adminMarketplaceAgentDto(agent: MarketplaceAgentRow): AdminMarketplaceAgentDto {
  const {
    scoutAccessCodeHash: _accessCodeHash,
    passwordHash: _passwordHash,
    registrationCodeHash: _registrationCodeHash,
    activationTokenHash: _activationTokenHash,
    ...safe
  } = agent;
  return safe;
}
