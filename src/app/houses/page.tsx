import type { Metadata, Viewport } from "next";
import { HouseFeed } from "@/components/marketplace/HouseFeed";
import { FounderProfileSection } from "@/components/FounderProfileSection";
import { MoveInServicesDirectory } from "@/components/marketplace/MoveInServices";
import { EnableNotificationsBanner } from "@/components/notifications/EnableNotificationsBanner";
import { withDatabaseReady } from "@/db/bootstrap";
import { isListingCode, PORTAL_SITE_URL, PUBLIC_SITE_URL, UNIT_TYPE_LABELS, type UnitType } from "@/lib/marketplace/constants";
import { normalizeAgentKey } from "@/lib/marketplace/filters";
import { formatViewingFeeNotice } from "@/lib/marketplace/listing-copy";
import { getPublicAgentSummary, getPublicListingByRef } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

/** Fallback preview image (the Ambua Nest icon, served from both www and the portal). */
const DEFAULT_OG_IMAGE = `${PUBLIC_SITE_URL}/icons/icon-512.png`;

const DEFAULT_METADATA: Metadata = {
  referrer: "no-referrer",
  title: "Eldoret Houses — Video walkthroughs from verified agents",
  description:
    "Bedsitters, 1-bedroom, 2-bedroom and shops to rent in Eldoret — Pioneer, Langas, Kapsoya, Elgon View, West Indies and more. Watch the video, call or WhatsApp the verified agent. Viewing fee charges apply.",
  alternates: { canonical: "https://www.ambuanestrealty.co.ke/houses" },
  openGraph: {
    title: "Eldoret Houses — Ambua Nest Realty",
    description: "Watch verified video walkthroughs of houses to rent in Eldoret and WhatsApp the agent directly. Viewing fee charges apply.",
    type: "website",
    images: [{ url: DEFAULT_OG_IMAGE, alt: "Ambua Nest Realty" }],
  },
  twitter: { card: "summary_large_image", images: [DEFAULT_OG_IMAGE] },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

type SearchParams = Record<string, string | string[] | undefined>;

function pickParam(params: SearchParams, key: string): string {
  const value = params[key];
  return (Array.isArray(value) ? value[0] : value) ?? "";
}

function kes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

/** Title/description/image + canonical and og:url for a deep link. */
function deepLinkMetadata(input: { title: string; description: string; image: string; query: URLSearchParams }): Metadata {
  const qs = input.query.toString();
  return {
    referrer: "no-referrer",
    title: input.title,
    description: input.description,
    alternates: { canonical: `${PUBLIC_SITE_URL}/houses${qs ? `?${qs}` : ""}` },
    openGraph: {
      title: input.title,
      description: input.description,
      type: "website",
      siteName: "Ambua Nest Realty",
      url: `${PORTAL_SITE_URL}/houses${qs ? `?${qs}` : ""}`,
      images: [{ url: input.image, alt: input.title }],
    },
    twitter: { card: "summary_large_image", title: input.title, description: input.description, images: [input.image] },
  };
}

/**
 * Open Graph tags for shared deep links — `/houses?listing=ANR-ELD-001`
 * (canonical share URL), `/houses?code=ANR-ELD-001` (legacy alias) and
 * `/houses?agent=ambuanestrealty`. Crawlers (WhatsApp, TikTok, Facebook) do
 * not run JavaScript, so these are rendered on the server. Anything unknown,
 * taken off the feed, or unverified falls back to the generic houses metadata.
 */
export async function generateMetadata({ searchParams }: { searchParams: Promise<SearchParams> }): Promise<Metadata> {
  const params = await searchParams;
  const code = pickParam(params, "code").trim().toUpperCase();
  const listingRef = pickParam(params, "listing").trim();
  const agentKey = normalizeAgentKey(pickParam(params, "agent"));

  try {
    const ref = isListingCode(code) ? code : listingRef;
    if (ref) {
      const listing = await withDatabaseReady(() => getPublicListingByRef(ref));
      if (listing) {
        const unit = UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType;
        const agentName = listing.agent.agencyName || listing.agent.name;
        const status = listing.availabilityStatus === "available" ? "Available now" : listing.availabilityStatus === "reserved" ? "Reserved" : "Taken";
        const title = `${listing.listingCode} · ${unit} in ${listing.eldoretArea} — ${kes(listing.monthlyRentKes)}/month`;
        const feeText = formatViewingFeeNotice(listing.viewingFeeKes);
        const description = `${status}. ${listing.title} by ${agentName}, a verified Eldoret agent. Watch the walkthrough, then call or WhatsApp the agent. ${feeText}.`;
        const image = listing.thumbnailUrl.startsWith("https://") ? listing.thumbnailUrl : DEFAULT_OG_IMAGE;
        return deepLinkMetadata({ title, description, image, query: new URLSearchParams({ listing: listing.listingCode }) });
      }
    }

    if (agentKey) {
      const agent = await withDatabaseReady(() => getPublicAgentSummary(agentKey));
      if (agent) {
        const agencyName = agent.agencyName || agent.name;
        const title = `${agencyName} — verified houses to rent in Eldoret`;
        const count = agent.liveListings;
        const description = `${count} verified video ${count === 1 ? "walkthrough" : "walkthroughs"} from ${agencyName} in Eldoret${agent.tiktokHandle ? `, also on TikTok @${agent.tiktokHandle}` : ""}. Watch, call or WhatsApp the agent.`;
        const image = agent.thumbnailUrl.startsWith("https://") ? agent.thumbnailUrl : DEFAULT_OG_IMAGE;
        return deepLinkMetadata({ title, description, image, query: new URLSearchParams({ agent: agentKey }) });
      }
    }
  } catch {
    // Metadata must never take the page down; the generic tags are the fallback.
  }
  return DEFAULT_METADATA;
}

/**
 * /houses — the public Eldoret video feed (also served on www via the static
 * bundle in `www-site/houses/`, which calls this portal's public API).
 */
export default async function HousesPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const pick = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  return (
    <>
    <HouseFeed
      initialFilters={{
        type: pick("type"),
        category: pick("category"),
        area: Array.isArray(params.area) ? params.area.join(",") : params.area,
        maxRent: pick("max_rent"),
        code: pick("code"),
        listing: pick("listing"),
        agent: pick("agent"),
        alertToken: pick("alert_token"),
      }}
    />
    <div className="mx-auto w-full max-w-3xl px-3 py-8">
      <div className="mb-4">
        <EnableNotificationsBanner role="tenant" />
      </div>
      <MoveInServicesDirectory />
    </div>
    {/* About the agency & the founder (migration 0033) */}
    <FounderProfileSection className="pb-12" />
    </>
  );
}
