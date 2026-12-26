"use client";

/**
 * Eldoret video house-hunting feed (CribHunter-style vertical reel).
 *
 * Mobile-first: one full-height listing per screen, scroll-snap, the video
 * autoplays (muted) when its card is in view and pauses when it leaves. Works
 * on www.ambuanestrealty.co.ke (static page → public API with CORS) and on
 * the portal at /houses. `apiBase` points at the portal when embedded on www.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AtSign, BadgeCheck, Clock3, MessageCircle, Phone, Play, Share2, SlidersHorizontal, Video, Wallet, X } from "lucide-react";
import { ELDORET_AREAS, FEED_UNIT_TYPES, UNIT_TYPE_LABELS, isUnitType, type UnitType } from "@/lib/marketplace/constants";
import { FEED_FILTER_CATEGORIES, UNIT_CATEGORY_LABELS, normalizeUnitCategory, type UnitCategory } from "@/lib/marketplace/unit-categories";
import { buildListingShareText, buildListingShareUrl } from "@/lib/marketplace/share";
import { formatViewingFeeNotice } from "@/lib/marketplace/listing-copy";
import { extractApproximateLandmark, formatListingLocation } from "@/lib/marketplace/location";
import { normalizeAgentKey } from "@/lib/marketplace/filters";
import type { PublicListing } from "@/lib/marketplace/server";
import { PwaInstallButton } from "@/components/PwaInstallButton";
import { HunterReviewsPanel, ManagedByBadge, StarRating } from "@/components/marketplace/trust-ui";
import { RatingBadge, RatingModal } from "@/components/marketplace/RatingModal";
import { computeFreshness } from "@/lib/marketplace/freshness";
import { Copy } from "lucide-react";
import { fetchRatingSummary, type RatingSummary } from "@/lib/marketplace/ratings";

interface FeedResponse {
  items: PublicListing[];
  total: number;
  page: { limit: number; offset: number; hasMore: boolean };
}

export interface HouseFeedProps {
  /** "" for same-origin; `https://portal.ambuanestrealty.co.ke` when embedded on www. */
  apiBase?: string;
  initialFilters?: { type?: string; category?: string; area?: string; maxRent?: string; code?: string; listing?: string; agent?: string };
}

const RENT_PRESETS = [5000, 8000, 10000, 15000, 20000, 30000, 50000];

function kes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

function relativeTime(iso: string): string {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return "";
  const diffMs = Date.now() - date.getTime();
  const hours = Math.floor(diffMs / 3_600_000);
  if (hours < 1) return "just now";
  if (hours < 24) return `${hours}h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return "yesterday";
  if (days < 30) return `${days} days ago`;
  return date.toLocaleDateString("en-KE", { day: "numeric", month: "short" });
}

function waLink(phone: string, text: string): string {
  return `https://wa.me/${phone.replace(/[^\d]/g, "")}?text=${encodeURIComponent(text)}`;
}

/** Opaque browser "Failed to fetch" (offline / CORS / portal down) → actionable copy. */
function isNetworkError(error: unknown): boolean {
  return error instanceof TypeError || /failed to fetch|networkerror|load failed/i.test(error instanceof Error ? error.message : "");
}

/** Public Ambua Nest Realty WhatsApp line used when the portal API is unreachable. */
const WHATSAPP_FALLBACK_PHONE = "254722712935";

function requestWhatsAppText(unitCategory: string, areas: string[], budget: number, notes: string): string {
  const parts = ["Hi Ambua Nest Realty, I would like to post a house request."];
  if (unitCategory) parts.push(`Looking for: ${UNIT_CATEGORY_LABELS[unitCategory as UnitCategory] ?? UNIT_TYPE_LABELS[unitCategory as UnitType] ?? unitCategory}.`);
  if (areas.length) parts.push(`Areas: ${areas.join(", ")}.`);
  if (budget > 0) parts.push(`Budget: KES ${budget.toLocaleString("en-KE")}/month.`);
  if (notes.trim()) parts.push(notes.trim());
  return parts.join(" ");
}

function friendlyRequestError(error: unknown): string {
  if (isNetworkError(error)) {
    return "Could not reach the Ambua Nest Realty portal. Check your connection and tap Retry, or continue on WhatsApp instead.";
  }
  return error instanceof Error ? error.message : "Could not send. Please try again.";
}

export function HouseFeed({ apiBase = "", initialFilters = {} }: HouseFeedProps) {
  const [unitType, setUnitType] = useState<UnitType | "">(isUnitType(initialFilters.type) ? initialFilters.type : "");
  const [unitCategory, setUnitCategory] = useState<string>(normalizeUnitCategory(initialFilters.category ?? ""));
  const [area, setArea] = useState<string>(initialFilters.area ?? "");
  const [maxRent, setMaxRent] = useState<number>(Number(initialFilters.maxRent ?? 0) || 0);
  // Deep link: canonical `?listing=<code|id>` (legacy `?code=` alias still works).
  const initialListingRef = (initialFilters.listing ?? initialFilters.code ?? "").trim();
  const [code, setCode] = useState<string>(
    /^ANR-ELD-\d{3,6}$/i.test(initialListingRef) ? initialListingRef.toUpperCase() : initialListingRef
  );
  // `?agent=ambuanestrealty` — one agent's verified feed (deep link from TikTok bio / WhatsApp).
  const [agent, setAgent] = useState<string>(normalizeAgentKey(initialFilters.agent));
  const [items, setItems] = useState<PublicListing[]>([]);
  const [total, setTotal] = useState(0);
  const [hasMore, setHasMore] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [filtersOpen, setFiltersOpen] = useState(false);
  const [inquiry, setInquiry] = useState<PublicListing | null>(null);
  const [reviewsFor, setReviewsFor] = useState<PublicListing | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [rateListingFor, setRateListingFor] = useState<PublicListing | null>(null);
  const [listingRatings, setListingRatings] = useState<Record<string, RatingSummary>>({});
  const containerRef = useRef<HTMLDivElement | null>(null);

  const query = useMemo(() => {
    const params = new URLSearchParams();
    if (code) {
      params.set("listing", code);
      if (/^ANR-ELD-\d{3,6}$/i.test(code)) params.set("code", code);
    }
    if (agent) params.set("agent", agent);
    if (unitCategory) params.set("category", unitCategory);
    else if (unitType) params.set("type", unitType);
    if (area) params.set("area", area);
    if (maxRent) params.set("max_rent", String(maxRent));
    if (code) params.set("availability", "all");
    params.set("limit", "20");
    return params;
  }, [code, unitType, unitCategory, area, maxRent, agent]);

  const load = useCallback(
    async (offset = 0) => {
      setLoading(true);
      setError("");
      try {
        const params = new URLSearchParams(query);
        params.set("offset", String(offset));
        const response = await fetch(`${apiBase}/api/public/listings?${params.toString()}`, { headers: { Accept: "application/json" } });
        if (!response.ok) throw new Error(`Feed unavailable (${response.status})`);
        const data = (await response.json()) as FeedResponse;
        setItems((prev) => (offset === 0 ? data.items : [...prev, ...data.items]));
        setTotal(data.total);
        setHasMore(data.page.hasMore);
      } catch (err) {
        setError(err instanceof Error ? err.message : "Could not load houses.");
      } finally {
        setLoading(false);
      }
    },
    [apiBase, query]
  );

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial + filter-driven feed load
    void load(0);
  }, [load]);

  useEffect(() => {
    // Opened by the WhatsApp auto-matcher's "post a House Request" link (…/houses#request).
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL hash once after hydration
    if (window.location.hash === "#request") setRequestOpen(true);
  }, []);

  // Deep-link highlight: when ?listing= resolves to a card, scroll it into
  // view once the feed has loaded (taken listings stay visible via
  // availability=all so their status banner can render).
  useEffect(() => {
    if (!code || !items.length) return;
    const match = items.find((i) => i.listingCode === code || i.id === code);
    if (!match) return;
    document.getElementById(match.listingCode)?.scrollIntoView({ block: "start" });
  }, [code, items]);

  // Keep the URL shareable (?listing=&category=&type=&area=&max_rent=).
  useEffect(() => {
    if (typeof window === "undefined") return;
    const url = new URL(window.location.href);
    url.search = "";
    if (code) url.searchParams.set("listing", code);
    if (agent) url.searchParams.set("agent", agent);
    if (unitCategory) url.searchParams.set("category", unitCategory);
    else if (unitType) url.searchParams.set("type", unitType);
    if (area) url.searchParams.set("area", area);
    if (maxRent) url.searchParams.set("max_rent", String(maxRent));
    window.history.replaceState(null, "", `${url.pathname}${url.search}${url.hash}`);
  }, [code, unitType, unitCategory, area, maxRent, agent]);

  // Autoplay the visible walkthrough and pause the rest. TikTok cards have no
  // file to control (TikTok's player runs its own playback), so they only count the view.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    const targets = Array.from(root.querySelectorAll<HTMLElement>("video[data-feed-video], article[data-feed-tiktok]"));
    if (!targets.length) return;
    const observer = new IntersectionObserver(
      (entries) => {
        for (const entry of entries) {
          const el = entry.target as HTMLElement;
          const video = el instanceof HTMLVideoElement ? el : null;
          if (entry.isIntersecting && entry.intersectionRatio >= 0.6) {
            video?.play().catch(() => undefined);
            const listingCode = el.dataset.code;
            if (listingCode && !el.dataset.counted) {
              el.dataset.counted = "1";
              fetch(`${apiBase}/api/public/listings/${listingCode}?view=1`, { method: "GET", keepalive: true }).catch(() => undefined);
            }
          } else {
            video?.pause();
          }
        }
      },
      { root, threshold: [0, 0.6, 1] }
    );
    targets.forEach((target) => observer.observe(target));
    return () => observer.disconnect();
  }, [items, apiBase]);

  // Fetch rating summaries for visible listings.
  const listingCodesKey = items.map(i => i.listingCode).join(",");
  useEffect(() => {
    if (!listingCodesKey) return;
    const codes = listingCodesKey.split(",").filter(Boolean);
    let cancelled = false;
    Promise.all(
      codes.map(code =>
        fetchRatingSummary(code, "listing", apiBase).then(summary => [code, summary] as const)
      )
    ).then(entries => {
      if (cancelled) return;
      const map: Record<string, RatingSummary> = {};
      for (const [code, summary] of entries) map[code] = summary;
      setListingRatings(prev => ({ ...prev, ...map }));
    });
    return () => { cancelled = true; };
  }, [listingCodesKey, apiBase]);

  const activeFilterCount = (unitCategory || unitType ? 1 : 0) + (area ? 1 : 0) + (maxRent ? 1 : 0);

  /** Called when the user taps a quick-filter chip. Clears the other filter. */
  function selectCategory(cat: string) {
    setUnitCategory(cat);
    if (cat) setUnitType(""); // category takes precedence over legacy type
  }

  return (
    <div className="relative flex h-[100dvh] w-full flex-col bg-black text-white">
      {/* Top bar */}
      <header className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-2 bg-gradient-to-b from-black/70 to-transparent px-3 pb-8 pt-[max(0.75rem,env(safe-area-inset-top))]">
        <div className="pointer-events-auto">
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-emerald-300">Ambua Nest Realty</p>
          <h1 className="text-lg font-extrabold leading-tight">Ambua Nest Realty · Houses</h1>
          <p className="text-[11px] text-white/70">{total ? `${total} verified ${total === 1 ? "listing" : "listings"}` : "Verified video walkthroughs"}</p>
        </div>
        <div className="pointer-events-auto flex gap-2">
          {agent ? (
            <button type="button" onClick={() => setAgent("")} className="rounded-full bg-white/15 px-3 py-2 text-xs font-bold backdrop-blur hover:bg-white/25">
              {items[0]?.agent.agencyName || agent} <X className="ml-1 inline h-3 w-3" />
            </button>
          ) : null}
          {code ? (
            <button type="button" onClick={() => setCode("")} className="rounded-full bg-white/15 px-3 py-2 text-xs font-bold backdrop-blur hover:bg-white/25">
              {code} <X className="ml-1 inline h-3 w-3" />
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => setFiltersOpen(true)}
            className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-3 py-2 text-xs font-bold backdrop-blur hover:bg-white/25"
          >
            <SlidersHorizontal className="h-4 w-4" /> Filters{activeFilterCount ? ` (${activeFilterCount})` : ""}
          </button>
        </div>
      </header>

      {/* Quick category chips — All, Bedsitter, 1–5 Bedroom, Own Compound, Commercial Shop */}
      <div className="pointer-events-none absolute inset-x-0 top-[calc(4.75rem+env(safe-area-inset-top))] z-20 px-3">
        <div className="pointer-events-auto flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
          <Chip active={!unitCategory && !unitType} onClick={() => { setUnitCategory(""); setUnitType(""); }}>All</Chip>
          {FEED_FILTER_CATEGORIES.map((cat) => (
            <Chip key={cat} active={unitCategory === cat} onClick={() => selectCategory(cat)}>
              {UNIT_CATEGORY_LABELS[cat]}
            </Chip>
          ))}
        </div>
      </div>

      {/* Feed */}
      <div ref={containerRef} className="h-full snap-y snap-mandatory overflow-y-scroll overscroll-contain [scrollbar-width:none]">
        {items.map((listing) => (
          <ListingCard
            key={listing.id}
            listing={listing}
            onInquire={() => setInquiry(listing)}
            onReviews={() => setReviewsFor(listing)}
            onRate={() => setRateListingFor(listing)}
            ratingSummary={listingRatings[listing.listingCode] ?? { ratingAvg: 0, ratingCount: 0, reviews: [] }}
            deepLinked={code === listing.listingCode || code === listing.id}
            onShowSimilar={(similar) => {
              setCode("");
              setUnitCategory(similar.listingTags?.[0] ?? normalizeUnitCategory(similar.unitCategory ?? ""));
              setUnitType("");
              setArea(similar.eldoretArea);
            }}
            onPostRequest={() => setRequestOpen(true)}
          />
        ))}

        {!loading && !items.length ? (
          <div className="flex h-full snap-start flex-col items-center justify-center gap-4 px-8 text-center">
            <Video className="h-10 w-10 text-emerald-300" />
            {code ? (
              <>
                <h2 className="text-xl font-extrabold">This listing is no longer available</h2>
                <p className="text-sm text-white/70">
                  <span className="font-mono font-bold">{code}</span> has been taken or archived.{" "}
                  {error || "Browse similar verified units instead, or post a custom House Request and an Eldoret agent will hunt for you."}
                </p>
                <button
                  type="button"
                  onClick={() => { setCode(""); setUnitCategory(""); setUnitType(""); setArea(""); setMaxRent(0); setAgent(""); }}
                  className="rounded-full bg-emerald-500 px-5 py-3 text-sm font-bold text-black"
                >
                  Show similar units
                </button>
              </>
            ) : (
              <>
                <h2 className="text-xl font-extrabold">No houses match yet</h2>
                <p className="text-sm text-white/70">
                  {error || "New verified videos land daily. Post a House Request and an Eldoret agent will hunt for you."}
                </p>
              </>
            )}
            <button type="button" onClick={() => setRequestOpen(true)} className="rounded-full bg-emerald-500 px-5 py-3 text-sm font-bold text-black">
              Post a House Request
            </button>
            {!code && (activeFilterCount || agent) ? (
              <button type="button" onClick={() => { setUnitType(""); setUnitCategory(""); setArea(""); setMaxRent(0); setCode(""); setAgent(""); }} className="text-xs font-semibold text-white/70 underline">
                Clear filters
              </button>
            ) : null}
          </div>
        ) : null}

        {loading ? (
          <div className="flex h-full snap-start items-center justify-center">
            <div className="h-10 w-10 animate-spin rounded-full border-4 border-white/20 border-t-emerald-400" />
          </div>
        ) : null}

        {hasMore && !loading ? (
          <div className="flex h-32 snap-start items-center justify-center">
            <button type="button" onClick={() => void load(items.length)} className="rounded-full bg-white/15 px-5 py-3 text-sm font-bold">
              Load more houses
            </button>
          </div>
        ) : null}

        {!loading && items.length ? (
          <div className="flex h-[40dvh] snap-start flex-col items-center justify-center gap-3 px-6 text-center">
            <p className="text-sm text-white/70">Didn&apos;t find it? Tell us what you need.</p>
            <button type="button" onClick={() => setRequestOpen(true)} className="rounded-full bg-emerald-500 px-5 py-3 text-sm font-bold text-black">
              Post a House Request
            </button>
            <PwaInstallButton className="inline-flex items-center gap-2 rounded-full bg-white/15 px-4 py-2.5 text-xs font-bold text-white" />
          </div>
        ) : null}
      </div>

      {filtersOpen ? (
        <Sheet title="Filter houses" onClose={() => setFiltersOpen(false)}>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Category</p>
          <div className="mb-4 flex flex-wrap gap-2">
            <LightChip active={!unitCategory && !unitType} onClick={() => { setUnitCategory(""); setUnitType(""); }}>Any</LightChip>
            {FEED_FILTER_CATEGORIES.map((cat) => (
              <LightChip key={cat} active={unitCategory === cat} onClick={() => selectCategory(cat)}>
                {UNIT_CATEGORY_LABELS[cat]}
              </LightChip>
            ))}
          </div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Eldoret neighbourhood</p>
          <div className="mb-4 flex flex-wrap gap-2">
            <LightChip active={!area} onClick={() => setArea("")}>Anywhere</LightChip>
            {ELDORET_AREAS.map((name) => (
              <LightChip key={name} active={area === name} onClick={() => setArea(name)}>
                {name}
              </LightChip>
            ))}
          </div>
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Max rent (KES / month)</p>
          <div className="mb-3 flex flex-wrap gap-2">
            <LightChip active={!maxRent} onClick={() => setMaxRent(0)}>Any</LightChip>
            {RENT_PRESETS.map((preset) => (
              <LightChip key={preset} active={maxRent === preset} onClick={() => setMaxRent(preset)}>
                ≤ {preset.toLocaleString("en-KE")}
              </LightChip>
            ))}
          </div>
          <input
            type="number"
            inputMode="numeric"
            min={0}
            step={500}
            value={maxRent || ""}
            onChange={(event) => setMaxRent(Math.max(0, Number(event.target.value) || 0))}
            placeholder="Custom budget e.g. 12000"
            className="mb-4 w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm text-slate-900"
          />
          <button type="button" onClick={() => setFiltersOpen(false)} className="w-full rounded-xl bg-[#0f3d2e] py-3 text-sm font-bold text-white">
            Show houses
          </button>
        </Sheet>
      ) : null}

      {inquiry ? <InquirySheet listing={inquiry} apiBase={apiBase} onClose={() => setInquiry(null)} /> : null}
      {reviewsFor ? (
        <Sheet title={`Hunter · ${reviewsFor.agent.name}`} onClose={() => setReviewsFor(null)}>
          <HunterReviewsPanel scoutId={reviewsFor.agent.id} agentName={reviewsFor.agent.name} apiBase={apiBase} />
        </Sheet>
      ) : null}
      {requestOpen ? (
        <HouseRequestSheet apiBase={apiBase} defaults={{ unitType, area, maxRent }} onClose={() => setRequestOpen(false)} />
      ) : null}
      {rateListingFor ? (
        <RatingModal
          itemId={rateListingFor.listingCode}
          itemType="listing"
          title={`${rateListingFor.listingCode} · ${rateListingFor.title}`}
          apiBase={apiBase}
          onClose={() => setRateListingFor(null)}
        />
      ) : null}
    </div>
  );
}

function Chip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold backdrop-blur transition ${active ? "bg-emerald-400 text-black" : "bg-white/15 text-white hover:bg-white/25"}`}
    >
      {children}
    </button>
  );
}

function LightChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${active ? "border-[#0f3d2e] bg-[#0f3d2e] text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}
    >
      {children}
    </button>
  );
}

function ListingCard({ listing, onInquire, onReviews, onRate, ratingSummary, deepLinked = false, onShowSimilar, onPostRequest }: { listing: PublicListing; onInquire: () => void; onReviews: () => void; onRate: () => void; ratingSummary: RatingSummary; deepLinked?: boolean; onShowSimilar?: (listing: PublicListing) => void; onPostRequest?: () => void }) {
  const [videoFit, setVideoFit] = useState<"cover" | "contain">("contain");
  const freshness = listing.freshness ?? computeFreshness(listing.lastVerifiedAt ?? listing.lastConfirmedAt);
  const available = listing.availabilityStatus === "available";
  const reserved = listing.availabilityStatus === "reserved";
  const agentPhone = listing.agent.phone.replace(/[^\d]/g, "");
  const agentWa = (listing.agent.whatsappPhone || listing.agent.phone).replace(/[^\d]/g, "");
  const shareUrl = buildListingShareUrl(listing.listingCode);
  const shareText = buildListingShareText({
    listingRef: listing.listingCode,
    title: listing.title,
    eldoretArea: listing.eldoretArea,
    monthlyRentKes: listing.monthlyRentKes,
    viewingFeeKes: listing.viewingFeeKes,
    scoutHandle: listing.agent.tiktokHandle,
    postedByName: listing.agent.name,
  });
  const unitLabel = UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType;
  // Approximate location only: road/estate + landmark, never an exact plot name.
  const locationLabel = formatListingLocation(
    unitLabel,
    listing.eldoretArea,
    listing.landmark || extractApproximateLandmark(listing.title, listing.description)
  );
  const feeNotice = formatViewingFeeNotice(listing.viewingFeeKes);
  const waText = `Hi ${listing.agent.name}, I saw ${listing.listingCode} "${listing.title}" (${unitLabel}, ${listing.eldoretArea}, ${kes(listing.monthlyRentKes)}/month) on Ambua Nest Realty. Is it still available? ${shareUrl}`;

  return (
    <article
      id={listing.listingCode}
      data-code={listing.listingCode}
      data-feed-tiktok={listing.tiktokEmbedUrl && !listing.videoUrl ? "" : undefined}
      className={`relative h-[100dvh] w-full snap-start snap-always overflow-hidden bg-slate-900 ${deepLinked ? "ring-4 ring-inset ring-emerald-400" : ""}`}
      data-deep-linked={deepLinked ? "true" : undefined}
    >
      {listing.videoUrl ? (
        <video
          data-feed-video
          data-code={listing.listingCode}
          className={`absolute inset-0 h-full w-full bg-black ${videoFit === "contain" ? "object-contain" : "object-cover"}`}
          src={listing.videoUrl}
          poster={listing.thumbnailUrl || undefined}
          playsInline
          muted
          loop
          preload="metadata"
          controls={false}
          onClick={(event) => {
            const video = event.currentTarget;
            if (video.paused) void video.play();
            else video.pause();
          }}
        />
      ) : listing.tiktokEmbedUrl ? (
        // TikTok's Embed Player: lazy-loaded, 9:16, centred between the header and the info block.
        <div className="absolute inset-x-0 bottom-[210px] top-[104px] z-[5] flex items-center justify-center px-2">
          <iframe
            src={listing.tiktokEmbedUrl}
            title={`${listing.title} — TikTok video`}
            loading="lazy"
            allow="encrypted-media; fullscreen; picture-in-picture"
            referrerPolicy="strict-origin-when-cross-origin"
            className="h-full max-w-full rounded-2xl border-0 bg-black shadow-2xl"
            style={{ aspectRatio: "9 / 16" }}
          />
        </div>
      ) : listing.thumbnailUrl ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={listing.thumbnailUrl} alt={listing.title} className="absolute inset-0 h-full w-full object-cover" />
      ) : null}
      <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/90 via-black/20 to-black/30" />

      {listing.videoUrl ? (
        <button
          type="button"
          onClick={() => setVideoFit((fit) => (fit === "contain" ? "cover" : "contain"))}
          className="absolute left-3 top-[calc(7.5rem+env(safe-area-inset-top))] z-10 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-semibold text-white/90 backdrop-blur"
          aria-label="Toggle video framing (fit whole video or fill screen)"
        >
          {videoFit === "contain" ? "Fit video" : "Fill screen"}
        </button>
      ) : null}

      {/* Status badge */}
      <div className="absolute right-3 top-[calc(7.5rem+env(safe-area-inset-top))] z-10 flex flex-col items-end gap-2">
        <span className={`rounded-full px-3 py-1 text-xs font-extrabold uppercase tracking-wide ${available ? "bg-emerald-400 text-black" : reserved ? "bg-amber-400 text-black" : "bg-rose-500 text-white"}`}>
          {available ? "Available" : reserved ? "Reserved" : "Taken"}
        </span>
        <span className="inline-flex items-center gap-1 rounded-full bg-black/50 px-2.5 py-1 text-[11px] font-semibold text-white/90 backdrop-blur">
          <Clock3 className="h-3 w-3" /> Last confirmed {relativeTime(listing.lastConfirmedAt)}
        </span>
        <span
          className={`rounded-full px-2.5 py-1 text-[11px] font-bold backdrop-blur ${freshness.bucket === "NEEDS_RECHECK" ? "bg-amber-400 text-black" : "bg-emerald-500/20 text-emerald-100 ring-1 ring-emerald-300/40"}`}
          title="Scout re-verification date"
        >
          {freshness.label}
        </span>
        <ManagedByBadge value={listing.managedBy} tone="dark" />
      </div>

      {/* Side actions */}
      <div className="absolute bottom-[calc(11.5rem+env(safe-area-inset-bottom))] right-3 z-10 flex flex-col items-center gap-4">
        <a href={`tel:+${agentPhone}`} className="flex flex-col items-center gap-1 text-[10px] font-bold" aria-label="Call agent">
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/15 backdrop-blur"><Phone className="h-5 w-5" /></span>
          Call
        </a>
        <a href={waLink(agentWa, waText)} target="_blank" rel="noopener noreferrer" className="flex flex-col items-center gap-1 text-[10px] font-bold" aria-label="WhatsApp agent" title={feeNotice}>
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#25D366] text-black"><MessageCircle className="h-5 w-5" /></span>
          WhatsApp
        </a>
        {listing.agent.tiktokProfileUrl || listing.tiktokVideoUrl ? (
          <a
            href={listing.agent.tiktokProfileUrl ?? listing.tiktokVideoUrl ?? undefined}
            target="_blank"
            rel="noopener noreferrer"
            className="flex flex-col items-center gap-1 text-[10px] font-bold"
            aria-label={listing.agent.tiktokHandle ? `TikTok profile @${listing.agent.tiktokHandle}` : "Open on TikTok"}
          >
            <span className="flex h-12 w-12 items-center justify-center rounded-full bg-[#fe2c55] text-white"><AtSign className="h-5 w-5" /></span>
            TikTok
          </a>
        ) : null}
        <button
          type="button"
          onClick={async () => {
            const data = { title: `${listing.title} — Ambua Nest Realty`, text: shareText, url: shareUrl };
            if (typeof navigator !== "undefined" && navigator.share) {
              await navigator.share(data).catch(() => undefined);
            } else if (typeof navigator !== "undefined" && navigator.clipboard) {
              await navigator.clipboard.writeText(`${shareText}\n${shareUrl}`).catch(() => undefined);
            }
          }}
          className="flex flex-col items-center gap-1 text-[10px] font-bold"
          aria-label="Share listing"
        >
          <span className="flex h-12 w-12 items-center justify-center rounded-full bg-white/15 backdrop-blur"><Share2 className="h-5 w-5" /></span>
          Share
        </button>
      </div>

      {/* Bottom info */}
      <div className="absolute inset-x-0 bottom-0 z-10 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pr-20">
        {deepLinked && !available ? (
          <div className="mb-2 rounded-xl bg-amber-400/95 px-3 py-2 text-xs font-semibold text-black shadow" role="status">
            <p>
              This unit is {reserved ? "reserved" : "taken"} — its status is shown above.{" "}
              {listing.listingCode} is no longer available to book.
            </p>
            <div className="mt-1.5 flex flex-wrap gap-2">
              <button type="button" onClick={() => onShowSimilar?.(listing)} className="rounded-full bg-black px-3 py-1 text-[11px] font-bold text-white">
                Show similar units
              </button>
              <button type="button" onClick={() => onPostRequest?.()} className="rounded-full bg-white px-3 py-1 text-[11px] font-bold text-black ring-1 ring-black/20">
                Post a House Request
              </button>
            </div>
          </div>
        ) : null}
        <div className="mb-2 flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 rounded-full bg-emerald-500/20 px-2.5 py-1 text-[11px] font-bold text-emerald-200 ring-1 ring-emerald-400/50">
            <BadgeCheck className="h-3.5 w-3.5" /> Verified Eldoret Agent
          </span>
          <button type="button" onClick={onReviews} className="inline-flex items-center rounded-full bg-black/30 px-2 py-1 backdrop-blur" aria-label={`Hunter rating ${listing.agent.ratingAvg.toFixed(1)} from ${listing.agent.reviewCount} reviews. Open reviews`}>
            <StarRating value={listing.agent.ratingAvg} count={listing.agent.reviewCount} tone="dark" />
          </button>
          <RatingBadge summary={ratingSummary} onClick={onRate} tone="dark" />
          {listing.auditStatus === "clean" ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-500/20 px-2.5 py-1 text-[10px] font-bold text-sky-100 ring-1 ring-sky-300/40">
              <BadgeCheck className="h-3 w-3" /> Anti-Scam audited
            </span>
          ) : listing.auditStatus === "flagged_review" ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-500/20 px-2.5 py-1 text-[10px] font-bold text-amber-100 ring-1 ring-amber-300/40">
              <BadgeCheck className="h-3 w-3" /> Audit reviewed
            </span>
          ) : null}
        </div>
        {listing.tiktokVideoUrl ? (
          <span className="mb-2 ml-2 inline-flex flex-wrap items-center gap-1.5">
            <a href={listing.tiktokVideoUrl} target="_blank" rel="noopener noreferrer" className="inline-flex items-center gap-1.5 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-bold text-white ring-1 ring-white/30 backdrop-blur">
              <Play className="h-3 w-3 fill-current" /> Open on TikTok
            </a>
            <button
              type="button"
              onClick={async () => {
                const url = listing.tiktokUrl || listing.tiktokVideoUrl || "";
                try {
                  await navigator.clipboard.writeText(url);
                } catch {
                  /* clipboard unavailable — the link above still works */
                }
              }}
              className="inline-flex items-center gap-1 rounded-full bg-white/15 px-2.5 py-1 text-[11px] font-bold text-white ring-1 ring-white/30 backdrop-blur"
              aria-label="Copy TikTok link"
              title="Copy TikTok link"
            >
              <Copy className="h-3 w-3" /> Copy link
            </button>
          </span>
        ) : null}
        <p className="text-sm font-semibold text-white/90">{listing.agent.agencyName || listing.agent.name}{listing.agent.agencyName && listing.agent.name !== listing.agent.agencyName ? ` · ${listing.agent.name}` : ""}</p>
        <h2 className="mt-1 text-xl font-extrabold leading-tight">{listing.title}</h2>
        <p className="mt-1 text-sm text-white/80">
          {locationLabel} · <span className="font-mono text-xs">{listing.listingCode}</span>
        </p>
        {/* Always visible next to the Call / WhatsApp actions. */}
        <p
          data-viewing-fee={listing.viewingFeeKes ?? ""}
          className="mt-1.5 inline-flex items-center gap-1 rounded-full bg-amber-400/90 px-2.5 py-1 text-[11px] font-extrabold text-black shadow"
        >
          <Wallet className="h-3.5 w-3.5" /> {feeNotice}
        </p>
        <p className="mt-1 text-2xl font-extrabold text-emerald-300">
          {kes(listing.monthlyRentKes)}<span className="text-sm font-semibold text-white/70">/month</span>
          {listing.depositKes ? <span className="ml-2 text-xs font-semibold text-white/60">Deposit {kes(listing.depositKes)}</span> : null}
        </p>
        {listing.amenities.length ? (
          <p className="mt-1 line-clamp-1 text-xs text-white/70">{listing.amenities.slice(0, 5).join(" · ")}</p>
        ) : null}
        <button
          type="button"
          onClick={onInquire}
          className="mt-3 w-full rounded-xl bg-white py-3 text-sm font-extrabold text-[#0f3d2e] shadow-lg active:scale-[0.99]"
        >
          Is this still available?
        </button>
      </div>
    </article>
  );
}

function Sheet({ title, onClose, children }: { title: string; onClose: () => void; children: React.ReactNode }) {
  return (
    <div className="fixed inset-0 z-40 flex items-end justify-center bg-black/60" onClick={onClose} role="dialog" aria-modal="true" aria-label={title}>
      <div
        className="max-h-[85dvh] w-full max-w-lg overflow-y-auto rounded-t-3xl bg-white px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 text-slate-900"
        onClick={(event) => event.stopPropagation()}
      >
        <div className="mx-auto mb-3 h-1.5 w-12 rounded-full bg-slate-300" />
        <div className="mb-3 flex items-center justify-between">
          <h3 className="text-base font-extrabold">{title}</h3>
          <button type="button" onClick={onClose} className="rounded-full p-2 text-slate-500 hover:bg-slate-100" aria-label="Close">
            <X className="h-5 w-5" />
          </button>
        </div>
        {children}
      </div>
    </div>
  );
}

function InquirySheet({ listing, apiBase, onClose }: { listing: PublicListing; apiBase: string; onClose: () => void }) {
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");
  const agentWa = (listing.agent.whatsappPhone || listing.agent.phone).replace(/[^\d]/g, "");
  const prefilled = `Hi, is ${listing.listingCode} "${listing.title}" still available? (${kes(listing.monthlyRentKes)}/month, ${listing.eldoretArea})`;

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setState("sending");
    try {
      const response = await fetch(`${apiBase}/api/public/house-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientName: name, clientPhone: phone, listingCode: listing.listingCode, unitType: listing.unitType, preferredAreas: [listing.eldoretArea], maxBudgetKes: listing.monthlyRentKes, notes: prefilled }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!response.ok) throw new Error(data.error || "Could not send");
      setState("sent");
      setMessage(data.message || "Sent. The agent will confirm on WhatsApp.");
    } catch (err) {
      setState("error");
      setMessage(friendlyRequestError(err));
    }
  };

  return (
    <Sheet title="Is this still available?" onClose={onClose}>
      <p className="mb-3 rounded-xl bg-slate-50 p-3 text-xs text-slate-700">
        <span className="font-mono font-bold">{listing.listingCode}</span> · {listing.title}
        <br />
        {formatListingLocation(UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType, listing.eldoretArea, listing.landmark || extractApproximateLandmark(listing.title, listing.description))}
        <br />Agent: <span className="font-semibold">{listing.agent.name}</span>
      </p>
      <p className="mb-3 rounded-xl bg-amber-50 p-3 text-xs font-bold text-amber-900 ring-1 ring-amber-200">
        {formatViewingFeeNotice(listing.viewingFeeKes)}
        <span className="mt-1 block text-[11px] font-semibold text-amber-800">
          Meet at the landmark you were given (e.g. near Tamasha). Never pay for a plot you have not seen.
        </span>
      </p>
      <p className="mb-3 rounded-xl bg-slate-50 p-3 text-[11px] text-slate-600 ring-1 ring-slate-200">
        <span className="font-bold text-slate-800">Commitment Fee &amp; Cancellation:</span> A commitment fee is required before the agent reserves the unit. Cancellations or no-shows after a confirmed viewing appointment may incur a transport reimbursement charge. Full terms are shared on request.
      </p>
      <a
        href={waLink(agentWa, prefilled)}
        target="_blank"
        rel="noopener noreferrer"
        className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl bg-[#25D366] py-3 text-sm font-extrabold text-black"
      >
        <MessageCircle className="h-4 w-4" /> Ask on WhatsApp now
      </a>
      <p className="mb-2 text-center text-[11px] text-slate-500">or leave your number and the agent calls you back</p>
      {state === "sent" ? (
        <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{message}</p>
      ) : (
        <form onSubmit={submit} className="space-y-2">
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name (optional)" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={120} />
          <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Your phone e.g. 0712 345 678" inputMode="tel" required className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={20} />
          <input type="text" name="website" tabIndex={-1} autoComplete="off" className="hidden" aria-hidden="true" />
          {state === "error" ? <p className="text-xs font-semibold text-rose-600">{message}</p> : null}
          <button type="submit" disabled={state === "sending"} className="w-full rounded-xl bg-[#0f3d2e] py-3 text-sm font-bold text-white disabled:opacity-50">
            {state === "sending" ? "Sending…" : "Request a call back"}
          </button>
        </form>
      )}
    </Sheet>
  );
}

function HouseRequestSheet({ apiBase, defaults, onClose }: { apiBase: string; defaults: { unitType: string; area: string; maxRent: number }; onClose: () => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [unitCategory, setUnitCategory] = useState(defaults.unitType);
  const [areas, setAreas] = useState<string[]>(defaults.area ? [defaults.area] : []);
  const [budget, setBudget] = useState(defaults.maxRent || 0);
  const [notes, setNotes] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setState("sending");
    try {
      const response = await fetch(`${apiBase}/api/public/house-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientName: name, clientPhone: phone, unitType: unitCategory, preferredAreas: areas, maxBudgetKes: budget, notes }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string };
      if (!response.ok) throw new Error(data.error || "Could not send");
      setState("sent");
      setMessage(data.message || "Request received.");
    } catch (err) {
      setState("error");
      setMessage(friendlyRequestError(err));
    }
  };

  return (
    <Sheet title="Post a House Request" onClose={onClose}>
      {state === "sent" ? (
        <p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{message}</p>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <div className="flex flex-wrap gap-2">
            {FEED_FILTER_CATEGORIES.map((cat) => (
              <LightChip key={cat} active={unitCategory === cat} onClick={() => setUnitCategory(cat)}>
                {UNIT_CATEGORY_LABELS[cat]}
              </LightChip>
            ))}
          </div>
          <div className="flex flex-wrap gap-2">
            {ELDORET_AREAS.map((area) => (
              <LightChip key={area} active={areas.includes(area)} onClick={() => setAreas((prev) => (prev.includes(area) ? prev.filter((a) => a !== area) : [...prev, area]))}>
                {area}
              </LightChip>
            ))}
          </div>
          <input type="number" inputMode="numeric" min={0} step={500} value={budget || ""} onChange={(event) => setBudget(Math.max(0, Number(event.target.value) || 0))} placeholder="Max budget KES / month" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={120} />
          <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Your WhatsApp number e.g. 0712 345 678" inputMode="tel" required className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={20} />
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Anything else? Move-in date, parking, water, near a school…" rows={3} className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={1000} />
          {state === "error" ? (
            <div className="space-y-2 rounded-xl bg-rose-50 p-3">
              <p role="alert" className="text-xs font-semibold text-rose-700">{message}</p>
              <div className="flex gap-2">
                <button type="submit" className="flex-1 rounded-xl bg-[#0f3d2e] py-2.5 text-sm font-bold text-white">Retry</button>
                <a href={waLink(WHATSAPP_FALLBACK_PHONE, requestWhatsAppText(unitCategory, areas, budget, notes))} target="_blank" rel="noopener noreferrer" className="flex flex-1 items-center justify-center gap-1 rounded-xl bg-[#25D366] py-2.5 text-sm font-bold text-black">
                  <MessageCircle className="h-4 w-4" /> WhatsApp
                </a>
              </div>
            </div>
          ) : null}
          <button type="submit" disabled={state === "sending"} className="w-full rounded-xl bg-[#0f3d2e] py-3 text-sm font-bold text-white disabled:opacity-50">
            {state === "sending" ? "Sending…" : "Send request to verified agents"}
          </button>
        </form>
      )}
    </Sheet>
  );
}
