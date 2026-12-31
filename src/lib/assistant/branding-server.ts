import { desc, eq, or } from "drizzle-orm";
import type { NextRequest } from "next/server";
import { db } from "@/db";
import { DEFAULT_AGENCY_ID, withDatabaseReady } from "@/db/bootstrap";
import { agencies } from "@/db/schema";
import {
  buildAssistantBranding,
  platformBranding,
  type AssistantBranding,
  type AssistantBrandingInput,
} from "./branding";
import {
  resolveAssistantIdentity,
  resolveIdentityByPortalToken,
  type AssistantIdentity,
} from "./identity";

/**
 * Server-side branding resolver.
 *
 * The assistant must speak as the workspace it is answering for, so branding is
 * loaded from `agencies` by the SERVER-RESOLVED `agencyId` — never from the
 * request body. An unverified visitor on the public site (or an unknown id)
 * resolves to Ambua Nest Realty, because that is the only public site we serve.
 *
 * A short in-memory cache keeps a chatty conversation from re-reading the row on
 * every turn; 60 seconds is far below the time it takes anyone to notice a
 * settings change, and it is keyed per agency so two workspaces can never share
 * a cache entry.
 */

const BRANDING_TTL_MS = 60_000;

const globalForBranding = globalThis as typeof globalThis & {
  __ambuaAssistantBranding?: Map<string, { at: number; value: AssistantBranding }>;
};

function cache(): Map<string, { at: number; value: AssistantBranding }> {
  if (!globalForBranding.__ambuaAssistantBranding) {
    globalForBranding.__ambuaAssistantBranding = new Map();
  }
  return globalForBranding.__ambuaAssistantBranding;
}

/** The columns branding needs — never the whole (secret-bearing) agency row. */
const BRANDING_COLUMNS = {
  id: agencies.id,
  slug: agencies.slug,
  name: agencies.name,
  displayName: agencies.displayName,
  phone: agencies.phone,
  secondaryPhone: agencies.secondaryPhone,
  email: agencies.email,
  contactEmail: agencies.contactEmail,
  address: agencies.address,
  cityCounty: agencies.cityCounty,
  tillNumber: agencies.tillNumber,
  paybillNumber: agencies.paybillNumber,
  penaltyTill: agencies.penaltyTill,
  penaltyPaybill: agencies.penaltyPaybill,
  penaltyAccountName: agencies.penaltyAccountName,
  rentTill: agencies.rentTill,
  rentPaybill: agencies.rentPaybill,
  rentAccountName: agencies.rentAccountName,
  bankName: agencies.bankName,
  bankAccountNumber: agencies.bankAccountNumber,
  bankAccountName: agencies.bankAccountName,
  isPlatformOwner: agencies.isPlatformOwner,
  isPrimary: agencies.isPrimary,
};

type BrandingRow = AssistantBrandingInput;

async function loadRow(agencyId: string): Promise<BrandingRow | null> {
  const [row] = await db
    .select(BRANDING_COLUMNS)
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  return row ?? null;
}

async function loadPlatformRow(): Promise<BrandingRow | null> {
  const [primary] = await db
    .select(BRANDING_COLUMNS)
    .from(agencies)
    .where(or(eq(agencies.isPrimary, true), eq(agencies.isPlatformOwner, true)))
    .orderBy(desc(agencies.isPrimary))
    .limit(1);
  if (primary) return primary;
  return loadRow(DEFAULT_AGENCY_ID);
}

function remember(key: string, value: AssistantBranding): AssistantBranding {
  cache().set(key, { at: Date.now(), value });
  return value;
}

/**
 * Branding for one workspace. `agencyId` is expected to come from a verified
 * identity; an empty or unknown id falls back to Ambua Nest Realty branding.
 *
 * `strict` is for channels where the brand is already known to be somebody
 * else's (a portal token, an inbound WhatsApp workspace): a database failure
 * must surface as an error so the widget hides, rather than silently dressing
 * another agency's page as Ambua Nest Realty.
 */
export async function loadAssistantBranding(
  agencyId?: string,
  options?: { strict?: boolean }
): Promise<AssistantBranding> {
  const id = (agencyId ?? "").trim();
  const key = id || "__platform__";
  const cached = cache().get(key);
  if (cached && Date.now() - cached.at < BRANDING_TTL_MS) return cached.value;

  try {
    const value = await withDatabaseReady(async () => {
      const row = id ? await loadRow(id) : await loadPlatformRow();
      if (!row) {
        // A verified agency id with no row is a broken workspace: public
        // channels may fall back to the platform desk, but a portal or webhook
        // workspace must fail closed rather than borrow our brand.
        if (options?.strict) {
          throw new Error("assistant_branding_agency_missing");
        }
        return platformBranding();
      }
      return buildAssistantBranding(row);
    });
    return remember(key, value);
  } catch (error) {
    if (options?.strict) throw error;
    console.error("[assistant/branding] load failed", error);
    return platformBranding();
  }
}

export interface BrandingRequestOptions {
  /** Needed for the logged-in `/dashboard` session cookie. */
  request?: NextRequest;
  /** `/portal/tenant/<token>` or `/portal/landlord/<token>`. */
  portalToken?: string;
  /** Verified assistant OTP session cookie / widget copy. */
  otpSessionToken?: string;
  /** Inbound WhatsApp webhook workspace, already routed by phone_number_id. */
  whatsappAgencyId?: string;
}

/**
 * Resolves the branding the desk may use for this request.
 *
 * Precedence: explicit webhook workspace → portal token → OTP session →
 * dashboard session → the public Ambua Nest site.
 *
 * A portal token or a webhook workspace already proves the page belongs to a
 * specific agency, so those two paths FAIL CLOSED (throw) instead of falling
 * back to platform branding.
 */
export async function resolveAssistantBrandingForRequest(
  options: BrandingRequestOptions
): Promise<AssistantBranding> {
  const { request, portalToken, otpSessionToken, whatsappAgencyId } = options;

  if (whatsappAgencyId) return loadAssistantBranding(whatsappAgencyId, { strict: true });

  if (portalToken) {
    const identity = await resolveIdentityByPortalToken(portalToken);
    if (!identity?.agencyId) {
      // Expired/withdrawn/caretaker token: never dress the page as our desk.
      throw new Error("assistant_branding_portal_token_unresolved");
    }
    return loadAssistantBranding(identity.agencyId, { strict: true });
  }

  try {
    const identity = await withDatabaseReady(() =>
      resolveAssistantIdentity({ request, otpSessionToken })
    );
    if (identity.agencyId) return loadAssistantBranding(identity.agencyId);
  } catch (error) {
    console.error("[assistant/branding] identity resolution failed", error);
  }

  return loadAssistantBranding("");
}

/** Branding for an identity that the caller already resolved. */
export async function assistantBrandingForIdentity(
  identity: AssistantIdentity
): Promise<AssistantBranding> {
  return loadAssistantBranding(identity.agencyId);
}
