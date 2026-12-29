/**
 * Public "About Ambua Nest Realty & Meet the Founder" profile (migration 0033).
 *
 * The values live on the platform owner's `agencies` row and are edited from
 * /settings/account. Public pages must never 500 because the database is cold,
 * so a load failure falls back to the seeded Ambua Nest Realty profile.
 */
import { desc, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { normalizeSocialLinks, type SocialLink } from "./split-rails";

export interface FounderProfile {
  agencyName: string;
  founderName: string;
  founderTitle: string;
  founderBio: string;
  founderPhotoUrl: string;
  cityCounty: string;
  agencyPhone: string;
  /** Penalty / agency-fee till (Ambua Nest Realty: 9597373 · Beavon Atambo). */
  agencyTill: string;
  tillOwner: string;
  socialLinks: SocialLink[];
  /** TRUE when rendered from the shipped fallback instead of the database. */
  fallback: boolean;
}

/** Ambua Nest Realty's shipped profile — used only when the row is unreachable. */
export const AMBUA_FOUNDER_FALLBACK: FounderProfile = {
  agencyName: "Ambua Nest Realty",
  founderName: "Beavon Atambo",
  founderTitle: "Founder & CEO (Chief)",
  founderBio:
    "Beavon Atambo is the Founder & CEO of Ambua Nest Realty, an Eldoret-based real estate and property management firm serving Uasin Gishu County. Known locally as Chief, Beavon built Ambua Nest Realty to eliminate fake listings, unverified agents, and messy manual rent records—combining on-the-ground property verification across Eldoret neighborhoods with transparent digital accounting, stamped receipts, and live landlord portals. Beyond real estate, Beavon is an active Uasin Gishu County Scout and a graduate of the Tatawwar SDG + Innovation program. Direct agency desk: 0722712935 | Official M-Pesa Till: 9597373 (registered under Beavon Atambo).",
  founderPhotoUrl: "/images/founder-beavon-atambo.png",
  cityCounty: "Eldoret, Uasin Gishu County, Kenya",
  agencyPhone: "0722712935",
  agencyTill: "9597373",
  tillOwner: "Beavon Atambo",
  socialLinks: [
    { platform: "tiktok", label: "Explore Eldoret", url: "https://www.tiktok.com/@exploreeldoret" },
    { platform: "tiktok", label: "Just Chief KE", url: "https://www.tiktok.com/@justchief.ke" },
    { platform: "facebook", label: "Eldoret House Finder", url: "https://www.facebook.com/eldorethousefinder" },
  ],
  fallback: true,
};

const TILL = "9597373";
const TILL_OWNER = "Beavon Atambo";
const DESK = "0722712935";

/**
 * The platform owner's public profile (falls back to the primary agency, then to
 * the shipped Ambua Nest Realty content). Never throws.
 */
export async function loadFounderProfile(): Promise<FounderProfile> {
  try {
    const [row] = await db
      .select({
        name: agencies.name,
        displayName: agencies.displayName,
        phone: agencies.phone,
        founderName: agencies.founderName,
        founderTitle: agencies.founderTitle,
        founderBio: agencies.founderBio,
        founderPhotoUrl: agencies.founderPhotoUrl,
        cityCounty: agencies.cityCounty,
        socialLinks: agencies.socialLinks,
        penaltyTill: agencies.penaltyTill,
        penaltyAccountName: agencies.penaltyAccountName,
      })
      .from(agencies)
      .where(eq(agencies.isPlatformOwner, true))
      .orderBy(desc(agencies.isPrimary))
      .limit(1);

    if (!row) return AMBUA_FOUNDER_FALLBACK;

    const socialLinks = normalizeSocialLinks(row.socialLinks);
    return {
      agencyName: row.displayName || row.name || "Ambua Nest Realty",
      founderName: row.founderName || AMBUA_FOUNDER_FALLBACK.founderName,
      founderTitle: row.founderTitle || AMBUA_FOUNDER_FALLBACK.founderTitle,
      founderBio: row.founderBio || AMBUA_FOUNDER_FALLBACK.founderBio,
      founderPhotoUrl: row.founderPhotoUrl || "",
      cityCounty: row.cityCounty || AMBUA_FOUNDER_FALLBACK.cityCounty,
      agencyPhone: row.phone || DESK,
      agencyTill: row.penaltyTill || TILL,
      tillOwner: row.penaltyAccountName || TILL_OWNER,
      socialLinks: socialLinks.length ? socialLinks : AMBUA_FOUNDER_FALLBACK.socialLinks,
      fallback: false,
    };
  } catch {
    return AMBUA_FOUNDER_FALLBACK;
  }
}
