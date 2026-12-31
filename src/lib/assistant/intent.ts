import type { AssistantIdentity } from "./identity";
import { deskContactPhrase, type AssistantBranding } from "./branding";

/**
 * A tenant-only request: "send my rent invoice", "my balance", "my receipt".
 * Matched on the caller's own wording so an admin asking about a named tenant
 * ("invoice for Grace Wanjiku") is NOT caught.
 */
const TENANT_SELF_SERVICE =
  /\b(?:send|get|pull|show|give|share|resend|email|whatsapp)\s+(?:me\s+)?(?:my|mine)\b[^.?!]*\b(?:rent\s+)?(?:invoice|receipt|balance|statement|arrears|rent\s+due)\b|\bmy\s+(?:rent\s+)?(?:invoice|receipt|balance|statement|arrears)\b/i;

export function isTenantSelfServiceRequest(text: string): boolean {
  return TENANT_SELF_SERVICE.test(text);
}

/**
 * Polite clarification for an authenticated agency admin who asked for a
 * tenant's personal billing. Admins never hold a tenant identity, so the
 * honest answer is to explain the sign-in and offer what they can pull.
 */
export function adminTenantActionReply(
  identity: AssistantIdentity,
  branding: AssistantBranding
): string {
  const who = identity.actorName ? ` ${identity.actorName}` : "";
  return `Hello${who}. You are signed in as the agency admin for ${branding.agencyName}, so I cannot send a rent invoice to your own account. I can pull your agency or plot report, or look up a specific tenant by name or unit number. Which would you like? For urgent help, ${deskContactPhrase(branding)}.`;
}
