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
import { BadgeCheck, CalendarClock, Check, Clock3, Eye, MessageCircle, Pause, Play, Share2, SlidersHorizontal, Star, Video, Wallet, X } from "lucide-react";
import {
  ALL_AREAS_LABEL, ALL_AREAS_SELECTION, FEED_UNIT_TYPES, HOUSE_REQUEST_AREA_OPTIONS,
  UNIT_TYPE_LABELS, isAllAreasActive, isUnitType, selectedAreaLabels, storedSelectedAreas, toggleAreaSelection,
  type UnitType,
} from "@/lib/marketplace/constants";
import { FEED_FILTER_CATEGORIES, UNIT_CATEGORY_LABELS, normalizeUnitCategory, type UnitCategory } from "@/lib/marketplace/unit-categories";
import { buildListingShareUrl, buildStatusCopyText, shareListingNative } from "@/lib/marketplace/share";
import { formatViewingFeeNotice, sanitizePublicListingText } from "@/lib/marketplace/listing-copy";
import { extractApproximateLandmark, formatListingLocation } from "@/lib/marketplace/location";
import { normalizeAgentKey } from "@/lib/marketplace/filters";
import type { PublicListing } from "@/lib/marketplace/server";
import { PwaInstallButton } from "@/components/PwaInstallButton";
import { HunterReviewsPanel, ManagedByBadge, StarRating } from "@/components/marketplace/trust-ui";
import { RatingBadge, RatingModal } from "@/components/marketplace/RatingModal";
import { computeFreshness } from "@/lib/marketplace/freshness";
import { Copy } from "lucide-react";
import { fetchRatingSummary, type RatingSummary } from "@/lib/marketplace/ratings";
import { HOUSE_ALERT_TOKEN_PATTERN, type HouseAlertChannel } from "@/lib/marketplace/house-alerts";
import { HouseAlertManager, HouseAlertOptIn } from "@/components/marketplace/HouseAlertControls";
import { ViewingBookingSheet } from "@/components/marketplace/ViewingBookingSheet";
import { setFeedAssistantContext } from "@/lib/assistant/public-context";

interface FeedResponse {
  items: PublicListing[];
  total: number;
  page: { limit: number; offset: number; hasMore: boolean };
}

export interface HouseFeedProps {
  /** "" for same-origin; `https://portal.ambuanestrealty.co.ke` when embedded on www. */
  apiBase?: string;
  initialFilters?: { type?: string; category?: string; area?: string; maxRent?: string; code?: string; listing?: string; agent?: string; alertToken?: string };
}

const RENT_PRESETS = [5000, 8000, 10000, 15000, 20000, 30000, 50000];

function kes(amount: number): string {
  return `KES ${Math.round(amount).toLocaleString("en-KE")}`;
}

function formatViewCount(count: number): string {
  if (count >= 1_000_000) return `${(count / 1_000_000).toFixed(1)}M views`;
  if (count >= 1_000) return `${(count / 1_000).toFixed(1)}K views`;
  return `${count} views`;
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
  if (areas.length) parts.push(`Areas: ${selectedAreaLabels(areas).join(", ")}.`);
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
  const selectedFilterAreas = area.split(",").map((value) => value.trim()).filter(Boolean);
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
  const [viewingFor, setViewingFor] = useState<PublicListing | null>(null);
  const [reviewsFor, setReviewsFor] = useState<PublicListing | null>(null);
  const [requestOpen, setRequestOpen] = useState(false);
  const [alertToken, setAlertToken] = useState(initialFilters.alertToken && HOUSE_ALERT_TOKEN_PATTERN.test(initialFilters.alertToken) ? initialFilters.alertToken : "");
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

  // Stabilised so React Compiler can keep `load`'s manual memoization
  // (`react-hooks/preserve-manual-memoization`): an inline state updater here
  // made the compiler infer `setItems` as a dependency of `load`, which did
  // not match `[apiBase, query]`.
  const markListingBooked = useCallback((listingCode: string, isBackup: boolean, expiresAt?: string) => {
    setItems((prev) => prev.map((item) => item.listingCode === listingCode
      ? {
          ...item,
          viewingBookedForViewing: true,
          viewingBookedUntil: expiresAt ?? item.viewingBookedUntil,
          viewingBackupCount: (item.viewingBackupCount ?? 0) + (isBackup ? 1 : 0),
        }
      : item));
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial + filter-driven feed load
    void load(0);
  }, [load]);

  useEffect(() => {
    // Opened by the WhatsApp auto-matcher's "post a House Request" link (…/houses#request).
    // eslint-disable-next-line react-hooks/set-state-in-effect -- reads the URL hash once after hydration
    if (window.location.hash === "#request") setRequestOpen(true);
    const token = new URLSearchParams(window.location.search).get("alert_token") || "";
    if (HOUSE_ALERT_TOKEN_PATTERN.test(token)) {
      setAlertToken(token);
      try { sessionStorage.setItem("anr-house-alert-token", token); } catch { /* storage may be disabled */ }
    } else if (!initialFilters.alertToken) {
      try { const stored = sessionStorage.getItem("anr-house-alert-token"); if (stored && HOUSE_ALERT_TOKEN_PATTERN.test(stored)) setAlertToken(stored); } catch { /* storage may be disabled */ }
    }
  }, [initialFilters.alertToken]);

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
              // Also bump the public TikTok-style view counter (deduped server-side).
              fetch(`${apiBase}/api/public/listings/${listingCode}/view`, { method: "POST", keepalive: true }).catch(() => undefined);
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

  // Publish the listing card currently on screen (and its bottom action-bar
  // height) for the floating Ambua Nest Desk widget. The launcher/drawer uses
  // the height to stay above WhatsApp / Book Viewing / Share / Rate · Details,
  // and the chat session receives the exact code, area, rent and viewing fee.
  useEffect(() => {
    const root = containerRef.current;
    if (!root) return;
    let activeCode = "";
    let resizeObserver: ResizeObserver | null = null;

    const measureActions = (article: HTMLElement) => {
      resizeObserver?.disconnect();
      const actions = article.querySelector<HTMLElement>("[data-listing-actions]");
      if (!actions) {
        setFeedAssistantContext({ actionsHeight: 0 });
        return;
      }
      const report = () => setFeedAssistantContext({ actionsHeight: actions.getBoundingClientRect().height });
      report();
      if (typeof ResizeObserver !== "undefined") {
        resizeObserver = new ResizeObserver(report);
        resizeObserver.observe(actions);
      }
    };

    const setActive = (code: string) => {
      if (code === activeCode) return;
      activeCode = code;
      const listing = items.find((i) => i.listingCode === code);
      const article = code ? root.querySelector<HTMLElement>(`article[data-code="${CSS.escape(code)}"]`) : null;
      setFeedAssistantContext({
        context: listing
          ? {
              listingCode: listing.listingCode,
              title: listing.title,
              area: listing.eldoretArea,
              rentKes: listing.monthlyRentKes,
              depositKes: listing.depositKes ?? null,
              viewingFeeKes: listing.viewingFeeKes ?? null,
              availabilityStatus: listing.availabilityStatus,
            }
          : null,
      });
      measureActions(article ?? root);
    };

    const articles = Array.from(root.querySelectorAll<HTMLElement>("article[data-code]"));
    if (!articles.length) {
      setFeedAssistantContext({ context: null, actionsHeight: 0 });
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        let best: { code: string; ratio: number } | null = null;
        for (const entry of entries) {
          const code = (entry.target as HTMLElement).dataset.code ?? "";
          if (entry.isIntersecting && (!best || entry.intersectionRatio > best.ratio)) {
            best = { code, ratio: entry.intersectionRatio };
          }
        }
        if (best && best.ratio >= 0.55) setActive(best.code);
      },
      { root, threshold: [0.55, 0.75, 1] }
    );
    articles.forEach((article) => observer.observe(article));

    // Initial card (including a deep-linked card before any scrolling).
    const visible = articles.find((article) => {
      const rect = article.getBoundingClientRect();
      const rootRect = root.getBoundingClientRect();
      return rect.top < rootRect.bottom && rect.bottom > rootRect.top;
    });
    setActive(visible?.dataset.code ?? articles[0]?.dataset.code ?? "");

    return () => {
      observer.disconnect();
      resizeObserver?.disconnect();
      setFeedAssistantContext({ context: null, actionsHeight: 0 });
    };
  }, [items]);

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
        {/* Right-edge scroll fade painted behind the chips (the row background,
            not a mask over the labels) so inactive chip text stays readable. */}
        <div aria-hidden="true" className="absolute inset-y-0 right-0 w-12 bg-gradient-to-l from-black/80 to-transparent" />
        <div className="pointer-events-auto relative flex gap-2 overflow-x-auto pb-1 [scrollbar-width:none]">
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
            onBookViewing={() => setViewingFor(listing)}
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
          <p className="mb-2 text-xs font-bold uppercase tracking-wide text-slate-500">Eldoret neighbourhood (choose one or more)</p>
          <div className="mb-4 flex flex-wrap gap-2" role="group" aria-label="Filter by Eldoret area">
            <LightChip active={!selectedFilterAreas.length || isAllAreasActive(selectedFilterAreas)} onClick={() => setArea("")}>All Areas</LightChip>
            {HOUSE_REQUEST_AREA_OPTIONS.map((name) => (
              <LightChip
                key={name}
                active={!isAllAreasActive(selectedFilterAreas) && selectedFilterAreas.includes(name)}
                onClick={() => setArea(toggleAreaSelection(selectedFilterAreas.filter((value) => !isAllAreasActive([value])), name).join(","))}
              >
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

      {inquiry ? (
        <InquirySheet
          listing={inquiry}
          apiBase={apiBase}
          onClose={() => setInquiry(null)}
          onRate={() => setRateListingFor(inquiry)}
          onBookViewing={() => { setInquiry(null); setViewingFor(inquiry); }}
        />
      ) : null}
      {viewingFor ? (
        <ViewingBookingSheet
          listing={viewingFor}
          apiBase={apiBase}
          onClose={() => setViewingFor(null)}
          onBooked={markListingBooked}
        />
      ) : null}
      {reviewsFor ? (
        <Sheet title={`Hunter · ${reviewsFor.agent.name}`} onClose={() => setReviewsFor(null)}>
          <HunterReviewsPanel scoutId={reviewsFor.agent.id} agentName={reviewsFor.agent.name} apiBase={apiBase} />
        </Sheet>
      ) : null}
      {alertToken ? (
        <Sheet title="Manage house-match alerts" onClose={() => { setAlertToken(""); try { sessionStorage.removeItem("anr-house-alert-token"); } catch { /* storage may be disabled */ } }}>
          <HouseAlertManager token={alertToken} apiBase={apiBase} />
        </Sheet>
      ) : null}
      {requestOpen ? (
        <HouseRequestSheet apiBase={apiBase} defaults={{ unitType: unitCategory || unitType, area, maxRent }} onClose={() => setRequestOpen(false)} onManage={(token) => { setRequestOpen(false); setAlertToken(token); try { sessionStorage.setItem("anr-house-alert-token", token); } catch { /* storage may be disabled */ } }} />
      ) : null}
      {rateListingFor ? (
        <RatingModal
          itemId={rateListingFor.listingCode}
          itemType="listing"
          title={`${rateListingFor.listingCode} · ${sanitizePublicListingText(rateListingFor.title)}`}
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
      className={`shrink-0 rounded-full px-3 py-1.5 text-xs font-bold transition ${active ? "bg-emerald-400 text-black" : "bg-black/70 text-white ring-1 ring-inset ring-white/25 hover:bg-black/85"}`}
    >
      {children}
    </button>
  );
}

function LightChip({ active, onClick, children }: { active: boolean; onClick: () => void; children: React.ReactNode }) {
  return (
    <button
      type="button"
      aria-pressed={active}
      onClick={onClick}
      className={`rounded-full border px-3 py-1.5 text-xs font-bold transition ${active ? "border-[#0f3d2e] bg-[#0f3d2e] text-white" : "border-slate-300 bg-white text-slate-700 hover:bg-slate-50"}`}
    >
      {children}
    </button>
  );
}

function ListingCard({ listing, onInquire, onBookViewing, onReviews, onRate, ratingSummary, deepLinked = false, onShowSimilar, onPostRequest }: { listing: PublicListing; onInquire: () => void; onBookViewing?: () => void; onReviews: () => void; onRate: () => void; ratingSummary: RatingSummary; deepLinked?: boolean; onShowSimilar?: (listing: PublicListing) => void; onPostRequest?: () => void }) {
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const [playing, setPlaying] = useState(false);
  const [copied, setCopied] = useState(false);
  // A failed image/video leaves the dark placeholder surface instead of a
  // white/blank bar above the status badges.
  const [mediaFailed, setMediaFailed] = useState(false);
  const freshness = listing.freshness ?? computeFreshness(listing.lastVerifiedAt ?? listing.lastConfirmedAt);
  const available = listing.availabilityStatus === "available";
  const reserved = listing.availabilityStatus === "reserved";
  const taken = listing.availabilityStatus === "taken";
  const agentWa = (listing.agent.whatsappPhone || listing.agent.phone).replace(/[^\d]/g, "");
  const shareUrl = buildListingShareUrl(listing.listingCode);
  const title = sanitizePublicListingText(listing.title);
  const shareable = {
    listingRef: listing.listingCode,
    title,
    eldoretArea: listing.eldoretArea,
    monthlyRentKes: listing.monthlyRentKes,
    viewingFeeKes: listing.viewingFeeKes,
    scoutHandle: listing.agent.tiktokHandle,
    postedByName: listing.agent.name,
  };
  const unitLabel = UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType;
  // Approximate location only: road/estate + landmark, never an exact plot name.
  const landmark = sanitizePublicListingText(listing.landmark || extractApproximateLandmark(listing.title, listing.description));
  const feeNotice = formatViewingFeeNotice(listing.viewingFeeKes);
  const waText = `Hi ${listing.agent.name}, I saw ${listing.listingCode} "${title}" (${unitLabel}, ${listing.eldoretArea}, ${kes(listing.monthlyRentKes)}/month) on Ambua Nest Realty. Is it still available? ${shareUrl}`;

  // Deduplicated meta line: every fact once. The title already states the unit
  // type / area / landmark in most captions, so those segments are dropped
  // here instead of repeating the title word-for-word below it.
  const titleLower = title.toLowerCase();
  const landmarkCore = landmark.replace(/^near\s+/i, "").trim().toLowerCase();
  const metaParts: string[] = [];
  const typeLabels =
    listing.listingTags && listing.listingTags.length
      ? listing.listingTags.map((t) => UNIT_CATEGORY_LABELS[t] ?? t)
      : unitLabel
        ? [unitLabel]
        : [];
  for (const typeSeg of typeLabels) {
    if (typeSeg && !titleLower.includes(typeSeg.toLowerCase()) && !metaParts.includes(typeSeg)) metaParts.push(typeSeg);
  }
  if (listing.eldoretArea && !titleLower.includes(listing.eldoretArea.toLowerCase())) metaParts.push(listing.eldoretArea);
  if (landmark && landmarkCore && !titleLower.includes(landmarkCore)) metaParts.push(landmark);

  // The ONE timestamp inside the media frame (last confirmed; a stale listing
  // also flags that it needs a scout re-check in the same chip).
  const confirmedRel = relativeTime(listing.lastConfirmedAt);
  const timestampParts: string[] = [];
  if (confirmedRel) timestampParts.push(`Last confirmed ${confirmedRel}`);
  if (freshness.bucket === "NEEDS_RECHECK") timestampParts.push("Needs re-check");
  const timestampChip = timestampParts.join(" · ");

  function flashCopied() {
    setCopied(true);
    window.setTimeout(() => setCopied(false), 2500);
  }
  async function handleShare() {
    const result = await shareListingNative(shareable);
    if (result === "copied") flashCopied();
  }
  async function handleCopyForStatus() {
    try {
      await navigator.clipboard.writeText(buildStatusCopyText(shareable));
      flashCopied();
    } catch {
      /* clipboard unavailable — Share above still works where supported */
    }
  }
  function togglePlay() {
    const video = videoRef.current;
    if (!video) return;
    if (video.paused) void video.play().catch(() => undefined);
    else video.pause();
  }

  return (
    <article
      id={listing.listingCode}
      data-code={listing.listingCode}
      data-feed-tiktok={listing.tiktokEmbedUrl && !listing.videoUrl ? "" : undefined}
      className={`relative flex h-[100dvh] w-full snap-start snap-always flex-col overflow-hidden bg-black ${deepLinked ? "ring-4 ring-inset ring-emerald-400" : ""} ${taken ? "opacity-75" : ""}`}
      data-deep-linked={deepLinked ? "true" : undefined}
    >
      {/* Media frame: a dark placeholder surface is always painted, the media
          itself sits in a constrained 4:5 box, and overflow is hidden — so a
          loading, missing or failed image/video never leaves a white/blank bar
          beside the status badges. The centre play control and the single
          timestamp chip are the only overlays. */}
      <div className="relative min-h-0 w-full min-w-0 flex-1 overflow-hidden bg-neutral-950">
        <div className="absolute inset-0 flex items-center justify-center bg-neutral-950 text-white/30" aria-hidden="true" data-media-placeholder>
          <div className="flex max-h-full w-full max-w-full aspect-[4/5] flex-col items-center justify-center gap-1.5 px-4 text-center">
            <Video className="h-7 w-7" />
            <span className="text-[10px] font-extrabold uppercase tracking-[0.16em] text-white/40">Video walkthrough</span>
          </div>
        </div>
        <div className="absolute left-1/2 top-1/2 aspect-[4/5] h-full max-w-full -translate-x-1/2 -translate-y-1/2 overflow-hidden">
          {listing.videoUrl && !mediaFailed ? (
            <video
              ref={videoRef}
              data-feed-video
              data-code={listing.listingCode}
              className="absolute inset-0 h-full w-full object-cover"
              src={listing.videoUrl}
              poster={listing.thumbnailUrl || undefined}
              playsInline
              muted
              loop
              preload="metadata"
              controls={false}
              onPlay={() => setPlaying(true)}
              onPause={() => setPlaying(false)}
              onError={() => setMediaFailed(true)}
              onClick={(event) => {
                const video = event.currentTarget;
                if (video.paused) void video.play();
                else video.pause();
              }}
            />
          ) : listing.tiktokEmbedUrl ? (
            // TikTok's Embed Player: lazy-loaded, 9:16, centred in the media frame.
            <div className="absolute inset-0 flex items-center justify-center">
              <iframe
                src={listing.tiktokEmbedUrl}
                title={`${title} — TikTok video`}
                loading="lazy"
                allow="encrypted-media; fullscreen; picture-in-picture"
                referrerPolicy="strict-origin-when-cross-origin"
                className="h-full max-w-full border-0 bg-neutral-950"
                style={{ aspectRatio: "9 / 16" }}
              />
            </div>
          ) : listing.thumbnailUrl && !mediaFailed ? (
            // eslint-disable-next-line @next/next/no-img-element
            <img src={listing.thumbnailUrl} alt={title} className="absolute inset-0 h-full w-full object-cover" onError={() => setMediaFailed(true)} />
          ) : null}
        </div>

        {listing.videoUrl && !mediaFailed ? (
          <button
            type="button"
            onClick={togglePlay}
            aria-label={playing ? "Pause walkthrough video" : "Play walkthrough video"}
            className={`anr-feed-play-toggle absolute left-1/2 top-1/2 z-10 flex h-16 w-16 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full bg-black/55 text-white ring-1 ring-white/25 backdrop-blur transition hover:bg-black/70 ${playing ? "opacity-60 hover:opacity-100" : "opacity-100"}`}
          >
            {playing ? <Pause className="h-7 w-7 fill-current" /> : <Play className="h-7 w-7 translate-x-0.5 fill-current" />}
          </button>
        ) : null}

        {taken ? (
          <div className="pointer-events-none absolute inset-0 z-20 flex items-center justify-center" aria-hidden="true">
            <div className="flex h-full w-full items-center justify-center overflow-hidden">
              <span className="origin-center -rotate-45 whitespace-nowrap border-4 border-rose-500 bg-black/60 px-8 py-3 text-3xl font-black uppercase tracking-widest text-rose-400 shadow-2xl backdrop-blur-sm">
                TAKEN
              </span>
            </div>
          </div>
        ) : null}

        {timestampChip ? (
          <span className="absolute bottom-3 left-3 z-10 inline-flex items-center gap-1 rounded-full bg-black/55 px-2.5 py-1 text-[11px] font-semibold text-white/90 backdrop-blur">
            <Clock3 className="h-3 w-3" /> {timestampChip}
          </span>
        ) : null}
      </div>

      {/* Below the media: one compact metadata strip, the deduplicated
          title / scout / area / rent lines, then a single action row. */}
      <div data-listing-actions className="relative z-10 bg-black px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3">
        {deepLinked && !available ? (
          <div className="mb-2.5 rounded-xl bg-amber-400/95 px-3 py-2 text-xs font-semibold text-black" role="status">
            <p>
              This unit is {reserved ? "reserved" : "taken"} — {listing.listingCode} is no longer available to book.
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

        <div className="mb-2.5 flex flex-wrap items-center gap-1.5" aria-label="Listing status and verification">
          <span className={`rounded-full px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide ${available ? "bg-emerald-400 text-black" : reserved ? "bg-amber-400 text-black" : "bg-rose-500 text-white"}`}>
            {available ? "Available" : reserved ? "Reserved" : "Taken"}
          </span>
          {available && listing.viewingBookedForViewing ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-sky-400 px-2.5 py-1 text-[10px] font-extrabold uppercase tracking-wide text-black" role="status">
              <CalendarClock className="h-3 w-3" /> Booked for Viewing
            </span>
          ) : null}
          <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2.5 py-1 text-[10px] font-bold text-emerald-200 ring-1 ring-emerald-400/50">
            <BadgeCheck className="h-3 w-3" /> Verified Eldoret Agent
          </span>
          <button type="button" onClick={onReviews} className="inline-flex items-center rounded-full bg-white/10 px-2 py-1 ring-1 ring-white/15" aria-label={`Hunter rating ${listing.agent.ratingAvg.toFixed(1)} from ${listing.agent.reviewCount} reviews. Open reviews`}>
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
          <ManagedByBadge value={listing.managedBy} tone="dark" />
          {typeof listing.viewCount === "number" && listing.viewCount > 0 ? (
            <span className="inline-flex items-center gap-1 rounded-full bg-white/10 px-2.5 py-1 text-[10px] font-bold text-white/80 ring-1 ring-white/15" aria-label={`${listing.viewCount} views`}>
              <Eye className="h-3 w-3" /> {formatViewCount(listing.viewCount)}
            </span>
          ) : null}
        </div>

        <div className="flex items-center justify-between gap-3">
          <p className="min-w-0 truncate text-[13px] font-semibold text-white/85">
            {listing.agent.agencyName || listing.agent.name}
            {listing.agent.agencyName && listing.agent.name !== listing.agent.agencyName ? ` · ${listing.agent.name}` : ""}
          </p>
          {listing.tiktokVideoUrl ? (
            <a href={listing.tiktokVideoUrl} target="_blank" rel="noopener noreferrer" className="shrink-0 text-[11px] font-bold text-white/70 underline underline-offset-2">
              TikTok ↗
            </a>
          ) : null}
        </div>
        <h2 className="mt-1 line-clamp-2 text-xl font-extrabold leading-tight">{title}</h2>
        <p className="mt-0.5 text-[13px] text-white/65">
          {metaParts.length ? `${metaParts.join(" · ")} · ` : ""}
          <span className="font-mono text-xs">{listing.listingCode}</span>
        </p>

        <p className="mt-1.5 flex flex-wrap items-baseline gap-x-2">
          <span className="text-2xl font-extrabold text-emerald-300">{kes(listing.monthlyRentKes)}</span>
          <span className="text-sm font-semibold text-white/70">/month</span>
          {listing.depositKes ? <span className="whitespace-nowrap text-xs font-semibold text-white/60">Deposit {kes(listing.depositKes)}</span> : null}
        </p>
        <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1">
          {/* Always visible next to the WhatsApp action. */}
          <p
            data-viewing-fee={listing.viewingFeeKes ?? ""}
            className="inline-flex items-center gap-1 rounded-full bg-amber-400/90 px-2.5 py-1 text-[11px] font-extrabold text-black"
          >
            <Wallet className="h-3.5 w-3.5" /> {feeNotice}
          </p>
          {listing.amenities.length ? (
            <p className="min-w-0 flex-1 truncate text-xs text-white/60">{listing.amenities.slice(0, 5).map(sanitizePublicListingText).join(" · ")}</p>
          ) : null}
        </div>

        {available && onBookViewing ? (
          <div className="mt-3 space-y-2">
            <div className="flex items-stretch gap-2">
              <a
                href={waLink(agentWa, waText)}
                target="_blank"
                rel="noopener noreferrer"
                title={feeNotice}
                className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#25D366] px-3 py-2.5 text-[13px] font-extrabold text-black"
              >
                <MessageCircle className="h-4 w-4 shrink-0" /> <span className="truncate">WhatsApp</span>
              </a>
              <button
                type="button"
                onClick={onBookViewing}
                aria-label={listing.viewingBookedForViewing ? "Join backup viewing for this listing" : "Book a viewing for this listing"}
                className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-sky-400 px-3 py-2.5 text-[13px] font-extrabold text-black"
              >
                <CalendarClock className="h-4 w-4 shrink-0" /> <span className="truncate">{listing.viewingBookedForViewing ? "Join Backup Viewing" : "Book Viewing"}</span>
              </button>
            </div>
            <div className="flex items-stretch gap-2">
              <button
                type="button"
                onClick={() => void handleShare()}
                aria-label="Share listing"
                className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/15 px-2.5 py-2 text-[11px] font-bold text-white backdrop-blur"
              >
                <Share2 className="h-4 w-4" /> Share
              </button>
              <button
                type="button"
                onClick={() => void handleCopyForStatus()}
                aria-label="Copy for Status"
                title="Copy for Status"
                className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/15 px-2.5 py-2 text-[11px] font-bold text-white backdrop-blur"
              >
                {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
              </button>
              <button
                type="button"
                onClick={onInquire}
                aria-label="Rate and details"
                className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white px-2.5 py-2 text-[11px] font-extrabold text-[#0f3d2e]"
              >
                <Star className="h-4 w-4 shrink-0 fill-current" /> <span className="truncate">Rate / Details</span>
              </button>
            </div>
          </div>
        ) : (
        <div className="mt-3 flex items-stretch gap-2">
          <a
            href={waLink(agentWa, waText)}
            target="_blank"
            rel="noopener noreferrer"
            title={feeNotice}
            className="inline-flex min-w-0 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-[#25D366] px-3 py-2.5 text-[13px] font-extrabold text-black"
          >
            <MessageCircle className="h-4 w-4 shrink-0" /> <span className="truncate">WhatsApp</span>
          </a>
          <button
            type="button"
            onClick={() => void handleShare()}
            aria-label="Share listing"
            className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/15 px-2.5 py-2.5 text-[11px] font-bold text-white backdrop-blur"
          >
            <Share2 className="h-4 w-4" /> Share
          </button>
          <button
            type="button"
            onClick={() => void handleCopyForStatus()}
            aria-label="Copy for Status"
            title="Copy for Status"
            className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white/15 px-2.5 py-2.5 text-[11px] font-bold text-white backdrop-blur"
          >
            {copied ? <Check className="h-4 w-4" /> : <Copy className="h-4 w-4" />}
          </button>
          <button
            type="button"
            onClick={onInquire}
            aria-label="Rate and details"
            className="inline-flex shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-xl bg-white px-2.5 py-2.5 text-[11px] font-extrabold text-[#0f3d2e]"
          >
            <Star className="h-4 w-4 fill-current" /> Rate / Details
          </button>
        </div>
        )}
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

function InquirySheet({ listing, apiBase, onClose, onRate, onBookViewing }: { listing: PublicListing; apiBase: string; onClose: () => void; onRate?: () => void; onBookViewing?: () => void }) {
  const [phone, setPhone] = useState("");
  const [name, setName] = useState("");
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");
  const agentWa = (listing.agent.whatsappPhone || listing.agent.phone).replace(/[^\d]/g, "");
  const title = sanitizePublicListingText(listing.title);
  const prefilled = `Hi, is ${listing.listingCode} "${title}" still available? (${kes(listing.monthlyRentKes)}/month, ${listing.eldoretArea})`;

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
        <span className="font-mono font-bold">{listing.listingCode}</span> · {title}
        <br />
        {formatListingLocation(UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType, listing.eldoretArea, sanitizePublicListingText(listing.landmark || extractApproximateLandmark(listing.title, listing.description)))}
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
      {onBookViewing && listing.availabilityStatus === "available" ? (
        <button
          type="button"
          onClick={onBookViewing}
          className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl bg-sky-400 py-3 text-sm font-extrabold text-black"
        >
          <CalendarClock className="h-4 w-4" /> {listing.viewingBookedForViewing ? "Join Backup Viewing" : "Book Viewing"}
        </button>
      ) : null}
      {onRate ? (
        <button
          type="button"
          onClick={() => {
            onClose();
            onRate();
          }}
          className="mb-3 flex w-full items-center justify-center gap-2 rounded-xl border border-slate-300 py-2.5 text-sm font-bold text-slate-800"
        >
          <Star className="h-4 w-4 fill-amber-400 text-amber-500" /> Rate this listing
        </button>
      ) : null}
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

function HouseRequestSheet({ apiBase, defaults, onClose, onManage }: { apiBase: string; defaults: { unitType: string; area: string; maxRent: number }; onClose: () => void; onManage: (token: string) => void }) {
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [requestTags, setRequestTags] = useState<string[]>(() => { const tag = normalizeUnitCategory(defaults.unitType); return tag && FEED_FILTER_CATEGORIES.includes(tag) ? [tag] : []; });
  const unitCategory = requestTags[0] || "";
  const [areas, setAreas] = useState<string[]>(() => {
    const initial = defaults.area.split(",").map((value) => value.trim()).filter(Boolean);
    return initial.length ? storedSelectedAreas(initial) : [];
  });
  const allAreas = isAllAreasActive(areas);
  const [budget, setBudget] = useState(defaults.maxRent || 0);
  const [notes, setNotes] = useState("");
  const [alertOptIn, setAlertOptIn] = useState(false);
  const [alertChannels, setAlertChannels] = useState<HouseAlertChannel[]>([]);
  const [alertToken, setAlertToken] = useState("");
  const submissionKey = useRef({ signature: "", key: "" });
  const [state, setState] = useState<"idle" | "sending" | "sent" | "error">("idle");
  const [message, setMessage] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (alertOptIn && !alertChannels.length) { setState("error"); setMessage("Choose at least one alert channel: Web Push, WhatsApp or SMS."); return; }
    const signature = JSON.stringify([name, phone, requestTags, areas, budget, notes, alertOptIn, alertOptIn ? alertChannels : []]);
    if (submissionKey.current.signature !== signature) submissionKey.current = { signature, key: typeof globalThis.crypto?.randomUUID === "function" ? globalThis.crypto.randomUUID() : `hreq_${Date.now()}_${Math.random().toString(36).slice(2)}` };
    setState("sending");
    try {
      const response = await fetch(`${apiBase}/api/public/house-requests`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ clientName: name, clientPhone: phone, unitType: unitCategory, unitCategory, unitTags: requestTags, area: allAreas ? "" : areas[0] || "", selectedAreas: areas, maxBudgetKes: budget, notes, alertOptIn, alertChannels: alertOptIn ? alertChannels : [], idempotencyKey: submissionKey.current.key }),
      });
      const data = (await response.json().catch(() => ({}))) as { error?: string; message?: string; alertToken?: string };
      if (!response.ok) throw new Error(data.error || "Could not send");
      setState("sent");
      setAlertToken(data.alertToken || "");
      setMessage(data.message || "Request received.");
    } catch (err) {
      setState("error");
      setMessage(friendlyRequestError(err));
    }
  };

  return (
    <Sheet title="Post a House Request" onClose={onClose}>
      {state === "sent" ? (
        <div className="space-y-3"><p className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{message}</p>{alertToken ? <button type="button" onClick={() => onManage(alertToken)} className="w-full rounded-xl border border-emerald-300 bg-emerald-50 px-3 py-2.5 text-xs font-bold text-emerald-900">Manage alerts / enable Web Push</button> : null}</div>
      ) : (
        <form onSubmit={submit} className="space-y-3">
          <p className="text-xs font-bold text-slate-600">Unit types (choose one or more)</p>
          <div className="flex flex-wrap gap-2">
            {FEED_FILTER_CATEGORIES.map((cat) => (
              <LightChip key={cat} active={requestTags.includes(cat)} onClick={() => setRequestTags((prev) => prev.includes(cat) ? prev.filter((tag) => tag !== cat) : [...prev, cat])}>
                {UNIT_CATEGORY_LABELS[cat]}
              </LightChip>
            ))}
          </div>
          <p className="text-xs font-bold text-slate-600">Eldoret areas / corridors (choose one or more)</p>
          <div className="flex flex-wrap gap-2" role="group" aria-label="Eldoret areas and corridors">
            <LightChip
              active={allAreas}
              onClick={() => setAreas((current) => toggleAreaSelection(current, ALL_AREAS_SELECTION))}
            >
              All Areas
            </LightChip>
            {HOUSE_REQUEST_AREA_OPTIONS.map((option) => (
              <LightChip
                key={option}
                active={!allAreas && areas.includes(option)}
                onClick={() => setAreas((prev) => toggleAreaSelection(prev, option))}
              >
                {option}
              </LightChip>
            ))}
          </div>
          <p className="text-[11px] text-slate-500">
            {allAreas ? `${ALL_AREAS_LABEL} selected` : areas.length ? `${areas.length} selected` : "Pick at least one area"}
          </p>
          <input type="number" inputMode="numeric" min={0} step={500} value={budget || ""} onChange={(event) => setBudget(Math.max(0, Number(event.target.value) || 0))} placeholder="Max budget KES / month" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" />
          <input value={name} onChange={(event) => setName(event.target.value)} placeholder="Your name" className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={120} />
          <input value={phone} onChange={(event) => setPhone(event.target.value)} placeholder="Your WhatsApp number e.g. 0712 345 678" inputMode="tel" required className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={20} />
          <textarea value={notes} onChange={(event) => setNotes(event.target.value)} placeholder="Anything else? Move-in date, parking, water, near a school…" rows={3} className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm" maxLength={1000} />
          <HouseAlertOptIn optedIn={alertOptIn} channels={alertChannels} onOptIn={setAlertOptIn} onChannels={setAlertChannels} />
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
