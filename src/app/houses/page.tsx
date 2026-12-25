import type { Metadata, Viewport } from "next";
import { HouseFeed } from "@/components/marketplace/HouseFeed";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: "Eldoret Houses — Video walkthroughs from verified agents",
  description:
    "Bedsitters, 1-bedroom, 2-bedroom and shops to rent in Eldoret — Pioneer, Langas, Kapsoya, Elgon View, West Indies and more. Watch the video, call or WhatsApp the verified agent.",
  alternates: { canonical: "https://www.ambuanestrealty.co.ke/houses" },
  openGraph: {
    title: "Eldoret Houses — Ambua Nest Realty",
    description: "Watch verified video walkthroughs of houses to rent in Eldoret and WhatsApp the agent directly.",
    type: "website",
  },
};

export const viewport: Viewport = {
  themeColor: "#000000",
  width: "device-width",
  initialScale: 1,
  maximumScale: 1,
  viewportFit: "cover",
};

/**
 * /houses — the public Eldoret video feed (also served on www via the static
 * bundle in `www-site/houses/`, which calls this portal's public API).
 */
export default async function HousesPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const params = await searchParams;
  const pick = (key: string) => {
    const value = params[key];
    return Array.isArray(value) ? value[0] : value;
  };
  return (
    <HouseFeed
      initialFilters={{
        type: pick("type"),
        area: pick("area"),
        maxRent: pick("max_rent"),
        code: pick("code"),
      }}
    />
  );
}
