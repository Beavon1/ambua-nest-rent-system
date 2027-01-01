"use client";

import React, { useCallback, useEffect, useRef, useState } from "react";
import { BadgeCheck, Clock3, Copy, Edit3, LogOut, MessageCircle, Plus, Share2, ShieldAlert, Trash2 } from "lucide-react";
import { api, apiErrorDetail, card, errorText, field, Field, Pill, primaryButton, quietButton } from "@/components/ui-kit";
import { ELDORET_AREAS, HOUSE_REQUEST_AREA_OPTIONS, UNIT_TYPE_LABELS, UNIT_TYPES } from "@/lib/marketplace/constants";
import {
  LISTING_LANDMARK_HELPER,
  LISTING_LANDMARK_LABEL,
  LISTING_LANDMARK_PLACEHOLDER,
  LISTING_TITLE_LABEL,
  LISTING_TITLE_PLACEHOLDER,
  formatViewingFeeNotice,
  parseViewingFeeKes,
  VIEWING_FEE_FIELD,
  VIEWING_FEE_HELPER,
  VIEWING_FEE_LABEL,
  VIEWING_FEE_PLACEHOLDER,
} from "@/lib/marketplace/listing-copy";
import { extractApproximateLandmark, formatListingLocation } from "@/lib/marketplace/location";
import {
  buildListingShareUrl,
  buildStatusCopyText,
  buildWhatsAppChatUrl,
  shareListingNative,
  STATUS_COPY_TOAST,
  type ShareableListing,
} from "@/lib/marketplace/share";
import {
  CAPTION_MISSING_RENT_LABEL,
  parseTikTokShareParams,
  type CaptionAutoFillPatch,
} from "@/lib/marketplace/caption-parser";
import { TikTokAutoFillBanner, TikTokAutoFillButton, useTikTokAutoFill } from "@/components/marketplace/TikTokAutoFill";
import {
  TIKTOK_IMPORT_ENDPOINTS,
  TIKTOK_IMPORT_FEE_NOTE,
  TIKTOK_IMPORT_PROGRESS,
  TIKTOK_IMPORT_SUCCESS,
  type ImportedTikTokMedia,
} from "@/lib/marketplace/tiktok-import-contract";
import { ClientRequestsTab } from "@/components/marketplace/ClientRequestsTab";
import { ViewingBookingsPanel } from "@/components/marketplace/ViewingBookingsPanel";
import { ClientFlagForm } from "@/components/marketplace/ClientFlagForm";
import { StarRating } from "@/components/marketplace/trust-ui";
import type { PropertyListingRow } from "@/db/schema";
import type { MarketplaceAgentDto } from "@/lib/marketplace/dto";

export type ScoutAgent = MarketplaceAgentDto;
type Tab = "profile" | "units" | "post" | "requests" | "viewings";

interface ProfileResponse { agent: ScoutAgent; stats: { total: number; live: number; pending: number; flagged: number; blocked: number }; areas: string[] }
interface ListingsResponse { listings: PropertyListingRow[] }
interface AuditResult { message?: string; listing?: PropertyListingRow }

function dateText(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

export function ScoutPortal({ initialAgent }: { initialAgent: ScoutAgent }) {
  const [agent, setAgent] = useState<ScoutAgent>(initialAgent);
  const [listings, setListings] = useState<PropertyListingRow[]>([]);
  const [stats, setStats] = useState<ProfileResponse["stats"]>({ total: 0, live: 0, pending: 0, flagged: 0, blocked: 0 });
  const [tab, setTab] = useState<Tab>("units");
  const [openRequestCount, setOpenRequestCount] = useState(0);
  const [viewingCount, setViewingCount] = useState(0);
  const [editing, setEditing] = useState<PropertyListingRow | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [toast, setToast] = useState("");
  const [justPosted, setJustPosted] = useState<PropertyListingRow | null>(null);
  const [busy, setBusy] = useState(false);
  // Web Share Target payload ("Share from TikTok" → Ambua Nest Realty).
  const [sharedPayload, setSharedPayload] = useState<{ tiktokUrl: string; sharedText: string } | null>(null);
  const sharedCapturedRef = useRef(false);

  const refresh = useCallback(async (): Promise<PropertyListingRow[]> => {
    try {
      const [profile, mine] = await Promise.all([
        api<ProfileResponse>("/api/scout/profile"),
        api<ListingsResponse>("/api/scout/listings"),
      ]);
      setAgent(profile.agent);
      setStats(profile.stats);
      setListings(mine.listings);
      setError("");
      return mine.listings;
    } catch (err) {
      setError(errorText(err));
      return [];
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- load only this scout's own data
    void refresh();
  }, [refresh]);

  useEffect(() => {
    if (agent.verificationStatus !== "verified") return;
    let active = true;
    const refreshCount = async () => {
      try {
        const data = await api<{ count?: number; requests?: unknown[] }>("/api/house-requests?status=open&countOnly=1");
        const count = typeof data.count === "number" ? data.count : data.requests?.length;
        if (active && typeof count === "number") setOpenRequestCount(count);
      } catch (err) {
        // Metadata-only diagnostic for a non-200 count response.
        const { status, code, message } = apiErrorDetail(err);
        if (status) {
          console.warn("[ScoutPortal] non-200", { endpoint: "/api/house-requests", status, code, reason: message.slice(0, 160), countOnly: true });
        }
        /* Keep the last known count; the board surfaces its own retryable error. */
      }
    };
    void refreshCount();
    const timer = window.setInterval(() => { void refreshCount(); }, 60_000);
    const onVisible = () => { if (document.visibilityState === "visible") void refreshCount(); };
    window.addEventListener("focus", onVisible);
    document.addEventListener("visibilitychange", onVisible);
    return () => { active = false; window.clearInterval(timer); window.removeEventListener("focus", onVisible); document.removeEventListener("visibilitychange", onVisible); };
  }, [agent.verificationStatus, tab]);

  useEffect(() => {
    // Shared from TikTok (PWA Web Share Target): open the post form with the
    // shared link/text; the form immediately runs the caption auto-parser.
    if (sharedCapturedRef.current) return;
    sharedCapturedRef.current = true;
    const shared = parseTikTokShareParams(new URLSearchParams(window.location.search));
    if (!shared.isShared) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time mount capture of the share payload
    setSharedPayload({ tiktokUrl: shared.tiktokUrl, sharedText: shared.sharedText });
    setTab("post");
    setEditing(null);
    // Drop the share params so a refresh does not re-open a fresh form.
    window.history.replaceState({}, "", window.location.pathname);
  }, []);

  const saveUnit = async (id: string | null, payload: object) => {
    setBusy(true);
    setError("");
    setNotice("");
    try {
      const result = await api<AuditResult>(id ? `/api/scout/listings/${id}` : "/api/scout/listings", {
        method: id ? "PATCH" : "POST",
        body: JSON.stringify(id ? { ...payload, action: "update" } : payload),
      });
      setNotice(result.message || (id ? "Listing updated and re-audited." : "Unit submitted for Anti-Scam Audit."));
      setEditing(null);
      setTab("units");
      const fresh = await refresh();
      // After Post Unit, surface the share panel for the new listing: the
      // create route's returned row, or the freshest row in My Units.
      if (!id) {
        const created =
          result.listing ??
          fresh.find((row) => row.listingCode && (payload as { title?: string }).title === row.title) ??
          fresh[0] ??
          null;
        setJustPosted(created);
      } else {
        setJustPosted(null);
      }
    } catch (err) {
      setError(errorText(err));
      throw err;
    } finally {
      setBusy(false);
    }
  };

  const unitAction = async (listing: PropertyListingRow, action: "mark_taken" | "mark_available" | "confirm" | "archive") => {
    setBusy(true);
    setError("");
    try {
      await api(`/api/scout/listings/${listing.id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const remove = async (listing: PropertyListingRow) => {
    if (!window.confirm(`Delete ${listing.listingCode}? This cannot be undone.`)) return;
    setBusy(true);
    try {
      await api(`/api/scout/listings/${listing.id}`, { method: "DELETE" });
      await refresh();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  const notifyShare = useCallback((message: string) => {
    setToast(message);
    window.setTimeout(() => setToast(""), 6000);
  }, []);

  const logout = async () => {
    await api("/api/auth/session", { method: "DELETE" }).catch(() => undefined);
    window.location.href = "/scout";
  };

  return (
    <div className="space-y-4">
      <header className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-forest">Ambua Nest Realty · Scout Portal</p>
          <h1 className="mt-1 text-xl font-extrabold text-slate-900">{agent.fullName}</h1>
          <p className="text-xs text-slate-500">@ {agent.tiktokHandle || "TikTok handle not set"} · {agent.primaryCity}, {agent.primaryCounty}</p>
          <div className="mt-1.5"><StarRating value={agent.ratingAvg} count={agent.reviewCount} /></div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {agent.verificationStatus === "verified" ? <Pill tone="good"><BadgeCheck className="mr-1 h-3.5 w-3.5" /> Verified scout</Pill> : agent.verificationStatus === "suspended" ? <Pill tone="bad">Suspended</Pill> : <Pill tone="warn"><Clock3 className="mr-1 h-3.5 w-3.5" /> {agent.verificationStatus}</Pill>}
          <button type="button" onClick={() => void logout()} className={quietButton}><LogOut className="h-4 w-4" /> Sign out</button>
        </div>
      </header>

      {agent.verificationStatus !== "verified" ? (
        <div className="flex items-start gap-3 rounded-2xl border border-amber-200 bg-amber-50 p-4 text-sm text-amber-900">
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0" />
          <div><p className="font-bold">{agent.verificationStatus === "suspended" ? "Your Scout account is suspended." : "Your profile is awaiting Ambua Nest Realty verification."}</p><p className="mt-1 text-xs">You can save a unit, but it will not appear publicly until verification and the Anti-Scam Audit are complete.{agent.verificationNote ? ` Note: ${agent.verificationNote}` : ""}</p></div>
        </div>
      ) : null}
      {error ? <p role="alert" className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      {notice ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}
      {toast ? <p role="status" className="rounded-xl bg-slate-900 p-3 text-sm font-semibold text-white">{toast}</p> : null}

      <nav className="flex gap-2 overflow-x-auto" aria-label="Scout Portal sections">
        <TabButton active={tab === "profile"} onClick={() => setTab("profile")}>Profile &amp; TikTok Handle</TabButton>
        <TabButton active={tab === "units"} onClick={() => { setTab("units"); setEditing(null); }}>My Units ({listings.length})</TabButton>
        <TabButton active={tab === "requests"} onClick={() => { setTab("requests"); setEditing(null); }}>House Requests ({openRequestCount})</TabButton>
        <TabButton active={tab === "viewings"} onClick={() => { setTab("viewings"); setEditing(null); }}>Viewing Bookings ({viewingCount})</TabButton>
        <TabButton active={tab === "post"} onClick={() => { setTab("post"); setEditing(null); }} disabled={agent.verificationStatus === "suspended"}>Post Unit</TabButton>
      </nav>

      {tab === "requests" ? <><ClientRequestsTab /><div className="mt-4"><ClientFlagForm /></div></> : null}
      {tab === "viewings" ? <ViewingBookingsPanel mode="scout" onCountChange={setViewingCount} /> : null}
      {tab === "profile" ? <ProfilePanel agent={agent} onSaved={async (updated) => { setAgent(updated); setNotice(updated.verificationStatus === "verified" ? "Profile saved." : "Profile saved. Re-verification may be required."); await refresh(); }} /> : null}
      {tab === "post" && agent.verificationStatus !== "suspended" ? <UnitForm agent={agent} onSave={(payload) => saveUnit(null, payload)} busy={busy} submitLabel="Submit unit for audit" sharedTikTokUrl={sharedPayload?.tiktokUrl ?? ""} sharedText={sharedPayload?.sharedText ?? ""} /> : null}
      {tab === "units" ? (
        <section className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2"><h2 className="text-base font-extrabold text-slate-900">My Units</h2><button type="button" className={quietButton} onClick={() => { setEditing(null); setTab("post"); }}><Plus className="h-4 w-4" /> Post another unit</button></div>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4"><Stat label="Total" value={stats.total} /><Stat label="Live" value={stats.live} /><Stat label="In review" value={stats.pending + stats.flagged} /><Stat label="Blocked" value={stats.blocked} /></div>
          {justPosted ? <ListingSharePanel listing={justPosted} agent={agent} onNotify={notifyShare} onDismiss={() => setJustPosted(null)} /> : null}
          {editing ? <UnitForm key={editing.id} agent={agent} initial={editing} onSave={(payload) => saveUnit(editing.id, payload)} busy={busy} submitLabel="Save & re-audit" onCancel={() => setEditing(null)} /> : null}
          <div className="space-y-3">
            {listings.map((listing) => (
              <article key={listing.id} className={`${card} space-y-3`}>
                <div className="flex flex-wrap items-start justify-between gap-2">
                  <div><p className="font-mono text-xs font-bold text-slate-500">{listing.listingCode}</p><h3 className="mt-1 text-sm font-extrabold text-slate-900">{listing.title}</h3><p className="mt-1 text-xs text-slate-600">{formatListingLocation(UNIT_TYPE_LABELS[listing.unitType as keyof typeof UNIT_TYPE_LABELS] ?? listing.unitType, listing.eldoretArea, extractApproximateLandmark(listing.title, listing.description))} · KES {listing.monthlyRentKes.toLocaleString("en-KE")}/month</p><p className="mt-1 text-[11px] font-bold text-amber-700">{formatViewingFeeNotice(listing.viewingFeeKes)}</p></div>
                  <div className="flex flex-wrap gap-1"><Pill tone={listing.moderationStatus === "live" ? "good" : listing.moderationStatus === "rejected" ? "bad" : "warn"}>{listing.moderationStatus}</Pill><Pill tone={listing.auditStatus === "clean" ? "good" : listing.auditStatus === "blocked" ? "bad" : "warn"}>{listing.auditStatus.replace("_", " ")}</Pill></div>
                </div>
                <p className="text-xs text-slate-500">Risk {listing.riskScore}/100 · audited {dateText(listing.auditedAt)} · {listing.availabilityStatus}</p>
                {Array.isArray(listing.auditFlags) && listing.auditFlags.length ? <ul className="space-y-1 text-xs text-amber-800">{listing.auditFlags.map((flag, index) => <li key={index}>• {typeof flag === "object" && flag && "message" in flag ? String(flag.message) : String(flag)}</li>)}</ul> : null}
                {listing.moderationNote ? <p className="text-xs italic text-rose-700">{listing.moderationNote}</p> : null}
                <ListingShareActions listing={listing} agent={agent} onNotify={notifyShare} />
                <div className="flex flex-wrap gap-2">
                  <button type="button" disabled={busy} onClick={() => setEditing(listing)} className={quietButton}><Edit3 className="h-4 w-4" /> Edit</button>
                  {listing.availabilityStatus === "taken" ? <button type="button" disabled={busy} onClick={() => void unitAction(listing, "mark_available")} className={quietButton}>Mark available</button> : <button type="button" disabled={busy} onClick={() => void unitAction(listing, "mark_taken")} className={quietButton}>Mark taken</button>}
                  <button type="button" disabled={busy} onClick={() => void unitAction(listing, "confirm")} className={quietButton}>Confirm today</button>
                  <button type="button" disabled={busy} onClick={() => void remove(listing)} className={`${quietButton} text-rose-700`}><Trash2 className="h-4 w-4" /> Delete</button>
                </div>
              </article>
            ))}
            {!listings.length ? <p className={`${card} text-sm text-slate-500`}>No units yet. Use Post Unit to add your first TikTok walkthrough.</p> : null}
          </div>
        </section>
      ) : null}
    </div>
  );
}

function shareableFromListing(listing: PropertyListingRow, agent: ScoutAgent): ShareableListing {
  return {
    listingRef: listing.listingCode || listing.id,
    title: listing.title,
    eldoretArea: listing.eldoretArea,
    monthlyRentKes: listing.monthlyRentKes,
    viewingFeeKes: listing.viewingFeeKes,
    scoutHandle: agent.tiktokHandle,
    postedByName: agent.fullName,
  };
}

/**
 * Share / WhatsApp Chat / Copy-for-Status for one unit. The URL is the
 * canonical `https://ambuanestrealty.co.ke/houses/?listing=<id>`; Share uses
 * the OS sheet (navigator.share) so scouts can pick WhatsApp Status
 * directly, WhatsApp Chat opens `https://wa.me/?text=…`, and Copy for
 * Status puts caption + URL on the clipboard with a Status toast.
 */
function ListingShareActions({ listing, agent, onNotify }: { listing: PropertyListingRow; agent: ScoutAgent; onNotify: (message: string) => void }) {
  const shareable = shareableFromListing(listing, agent);
  const shareUrl = buildListingShareUrl(shareable.listingRef);
  return (
    <div className="space-y-1.5">
      <a href={shareUrl} target="_blank" rel="noopener noreferrer" className="block truncate font-mono text-[11px] font-semibold text-forest underline">
        {shareUrl}
      </a>
      <div className="flex flex-wrap gap-2">
        <button
          type="button"
          className={quietButton}
          onClick={async () => {
            const outcome = await shareListingNative(shareable);
            if (outcome === "copied") onNotify(STATUS_COPY_TOAST);
            else if (outcome === "unavailable") onNotify("Sharing is not available here — use Copy for Status instead.");
          }}
        >
          <Share2 className="h-4 w-4" /> Share
        </button>
        <a
          href={buildWhatsAppChatUrl(buildStatusCopyText(shareable))}
          target="_blank"
          rel="noopener noreferrer"
          className={quietButton}
        >
          <MessageCircle className="h-4 w-4" /> WhatsApp Chat
        </a>
        <button
          type="button"
          className={quietButton}
          onClick={async () => {
            try {
              await navigator.clipboard.writeText(buildStatusCopyText(shareable));
              onNotify(STATUS_COPY_TOAST);
            } catch {
              onNotify("Could not copy — open the link above and copy the caption from /houses.");
            }
          }}
        >
          <Copy className="h-4 w-4" /> Copy for Status
        </button>
      </div>
    </div>
  );
}

/** Shown right after Post Unit so the scout can share before leaving. */
function ListingSharePanel({ listing, agent, onNotify, onDismiss }: { listing: PropertyListingRow; agent: ScoutAgent; onNotify: (message: string) => void; onDismiss: () => void }) {
  return (
    <section className="space-y-2 rounded-2xl border border-emerald-200 bg-emerald-50 p-4" aria-label="Share your new unit">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <h3 className="text-sm font-extrabold text-emerald-900">Unit posted — share it anywhere</h3>
          <p className="mt-0.5 text-xs text-emerald-800">
            {listing.listingCode} · {listing.title}. Send it to WhatsApp Status or a chat with the buttons below.
          </p>
        </div>
        <button type="button" onClick={onDismiss} className="text-xs font-bold text-emerald-700 underline">Dismiss</button>
      </div>
      <ListingShareActions listing={listing} agent={agent} onNotify={onNotify} />
    </section>
  );
}

function TabButton({ active, onClick, disabled, children }: { active: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return <button type="button" disabled={disabled} onClick={onClick} className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-bold disabled:opacity-40 ${active ? "bg-forest text-white" : "border border-hairline-strong bg-white text-slate-700"}`}>{children}</button>;
}

function Stat({ label, value }: { label: string; value: number }) {
  return <div className="rounded-xl bg-group p-3"><p className="num text-xl font-extrabold text-slate-900">{value}</p><p className="text-[11px] font-semibold text-slate-500">{label}</p></div>;
}

function ProfilePanel({ agent, onSaved }: { agent: ScoutAgent; onSaved: (agent: ScoutAgent) => Promise<void> }) {
  const [fullName, setFullName] = useState(agent.fullName);
  const [callPhone, setCallPhone] = useState(agent.phone);
  const [whatsappPhone, setWhatsappPhone] = useState(agent.whatsappPhone || agent.phone);
  const [primaryCounty, setPrimaryCounty] = useState(agent.primaryCounty);
  const [primaryCity, setPrimaryCity] = useState(agent.primaryCity);
  const [estates, setEstates] = useState<string[]>(agent.operatingEstates ?? []);
  const [tiktokHandle, setTiktokHandle] = useState(agent.tiktokHandle ?? "");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [verificationNotice, setVerificationNotice] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true); setError("");
    try {
      const result = await api<{ agent: ScoutAgent; phoneVerificationRequired?: boolean; message?: string }>("/api/scout/profile", { method: "PATCH", body: JSON.stringify({ fullName, callPhone, whatsappPhone, primaryCounty, primaryCity, operatingEstates: estates, tiktokHandle }) });
      await onSaved(result.agent);
      if (result.phoneVerificationRequired) {
        setVerificationNotice(result.message ?? "Check SMS and WhatsApp for the new one-time phone verification code.");
      } else {
        setVerificationNotice("");
      }
    } catch (err) { setError(errorText(err)); } finally { setBusy(false); }
  };
  return (
    <form onSubmit={submit} className={`${card} space-y-4`}>
      <div><h2 className="text-base font-extrabold text-slate-900">Profile &amp; TikTok Handle</h2><p className="mt-1 text-xs text-slate-500">Only you can edit this profile. Changing your identity or TikTok handle requires re-verification.</p></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Full name"><input className={field} required minLength={2} value={fullName} onChange={(e) => setFullName(e.target.value)} /></Field>
        <Field label="TikTok handle"><input className={field} required maxLength={120} value={tiktokHandle} onChange={(e) => setTiktokHandle(e.target.value)} /></Field>
        <Field label="Call phone"><input className={field} required inputMode="tel" value={callPhone} onChange={(e) => setCallPhone(e.target.value)} /></Field>
        <Field label="WhatsApp number"><input className={field} required inputMode="tel" value={whatsappPhone} onChange={(e) => setWhatsappPhone(e.target.value)} /></Field>
        <Field label="Primary county"><input className={field} required value={primaryCounty} onChange={(e) => setPrimaryCounty(e.target.value)} /></Field>
        <Field label="Primary city"><input className={field} required value={primaryCity} onChange={(e) => setPrimaryCity(e.target.value)} /></Field>
      </div>
      <div><p className="mb-2 text-xs font-semibold text-slate-600">Operating estates (choose one or more)</p><div className="flex flex-wrap gap-2" role="group" aria-label="Operating estates"><button type="button" aria-pressed={estates.length === ELDORET_AREAS.length} onClick={() => setEstates((current) => current.length === ELDORET_AREAS.length ? [] : [...ELDORET_AREAS])} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${estates.length === ELDORET_AREAS.length ? "border-forest bg-forest text-white" : "border-hairline-strong bg-white text-slate-700"}`}>All Areas</button>{HOUSE_REQUEST_AREA_OPTIONS.map((area) => { const active = estates.includes(area); return <button key={area} type="button" aria-pressed={active} onClick={() => setEstates((prev) => active ? prev.filter((item) => item !== area) : [...prev, area])} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${active ? "border-forest bg-forest text-white" : "border-hairline-strong bg-white text-slate-700"}`}>{area}</button>; })}</div></div>
      {verificationNotice ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-xs font-semibold text-emerald-800">{verificationNotice}</p> : null}
      {error ? <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p> : null}
      <div className="flex flex-wrap items-center gap-2"><button type="submit" disabled={busy || !estates.length} className={primaryButton}>{busy ? "Saving…" : "Save profile"}</button><a href="/scout/forgot-password" className={quietButton}>Reset password by SMS + WhatsApp</a></div>
      {!agent.phoneVerifiedAt ? <p className="text-xs font-semibold text-amber-700">Confirm your phone with a one-time code before signing in again.</p> : null}
    </form>
  );
}

interface UnitPayload {
  title: string;
  description: string;
  unitType: string;
  eldoretArea: string;
  county: string;
  city: string;
  monthlyRentKes: number;
  depositKes: number;
  /** Optional upfront viewing fee; `null` keeps "Viewing fee charges apply" without a figure. */
  viewingFeeKes: number | null;
  tiktokVideoUrl: string;
  /**
   * The TikTok MP4 stored by `/api/scout/import-tiktok` (scouts never upload
   * files themselves). The server re-verifies ownership before accepting it.
   */
  videoUrl: string;
  /** Imported cover thumbnail (poster) for that stored video. */
  thumbnailUrl: string;
  /** Marks `videoUrl` as a platform import from this listing's TikTok link. */
  tiktokImport: boolean;
  callPhone: string;
  whatsappPhone: string;
  amenities: string[];
}

function UnitForm({ agent, initial, onSave, busy, submitLabel, onCancel, sharedTikTokUrl = "", sharedText = "" }: { agent: ScoutAgent; initial?: PropertyListingRow; onSave: (payload: UnitPayload) => Promise<void>; busy: boolean; submitLabel: string; onCancel?: () => void; sharedTikTokUrl?: string; sharedText?: string }) {
  const [title, setTitle] = useState(initial?.title ?? "");
  const [description, setDescription] = useState(initial?.description ?? "");
  const [unitType, setUnitType] = useState(initial?.unitType ?? "bedsitter");
  const [area, setArea] = useState(initial?.eldoretArea ?? agent.operatingEstates?.[0] ?? ELDORET_AREAS[0]);
  const [county, setCounty] = useState(initial?.county ?? agent.primaryCounty);
  const [city, setCity] = useState(initial?.city ?? agent.primaryCity);
  const [rent, setRent] = useState(String(initial?.monthlyRentKes ?? ""));
  const [deposit, setDeposit] = useState(String(initial?.depositKes ?? 0));
  const [tiktokUrl, setTiktokUrl] = useState(initial?.tiktokVideoUrl || sharedTikTokUrl || "");
  // The clean MP4 stored by /api/scout/import-tiktok. Scouts never upload
  // files, so this (plus the imported cover) is their only R2 media — and it
  // plays in the website player instead of a TikTok iframe.
  const [videoUrl, setVideoUrl] = useState(initial?.videoUrl ?? "");
  const [coverUrl, setCoverUrl] = useState(initial?.thumbnailUrl ?? "");
  const [importedVideo, setImportedVideo] = useState<ImportedTikTokMedia | null>(null);
  const [callPhone, setCallPhone] = useState(initial?.callPhone || agent.phone);
  const [whatsappPhone, setWhatsappPhone] = useState(initial?.whatsappPhone || agent.whatsappPhone || agent.phone);
  const [amenities, setAmenities] = useState((initial?.amenities ?? []).join(", "));
  const [viewingFee, setViewingFee] = useState(initial?.viewingFeeKes != null ? String(initial.viewingFeeKes) : "");
  const [error, setError] = useState("");
  const parsedFee = parseViewingFeeKes(viewingFee);
  // Live preview of exactly what the public feed will say.
  const feePreview = parsedFee.ok ? formatViewingFeeNotice(parsedFee.value) : null;

  // "Auto-fill from TikTok caption" — manual paste stays fully intact; the
  // patch only fills fields the scout has not edited yet.
  const autoFill = useTikTokAutoFill({
    endpoint: "/api/scout/parse-tiktok",
    importEndpoint: TIKTOK_IMPORT_ENDPOINTS.scout,
    getCurrent: () => ({
      title,
      description,
      unitType,
      eldoretArea: area,
      monthlyRentKes: rent,
      depositKes: deposit,
      viewingFeeKes: viewingFee,
    }),
    applyPatch: (patch: CaptionAutoFillPatch) => {
      if (patch.title !== undefined) setTitle(patch.title);
      // Selects always hold a value/default, so on an edit form they are
      // never changed by auto-fill — only on a fresh listing.
      if (!initial && patch.unitType !== undefined) setUnitType(patch.unitType);
      if (!initial && patch.eldoretArea !== undefined) setArea(patch.eldoretArea);
      if (patch.monthlyRentKes !== undefined) setRent(String(patch.monthlyRentKes));
      if (patch.depositKes !== undefined) setDeposit(String(patch.depositKes));
      if (patch.viewingFeeKes !== undefined) setViewingFee(String(patch.viewingFeeKes));
      if (patch.description !== undefined) setDescription(patch.description);
    },
    isEmptyForm: () => !title.trim() && !rent.trim() && !viewingFee.trim(),
    onVideoImported: (media) => {
      setImportedVideo(media);
      setVideoUrl(media.videoUrl);
      if (media.coverUrl) setCoverUrl((current) => current || media.coverUrl);
    },
    // A different/cleared link must not keep this post's MP4 on the listing.
    onVideoCleared: () => {
      setImportedVideo(null);
      setVideoUrl("");
      setCoverUrl("");
    },
  });
  const rentMissingAfterAutoFill = autoFill.autoFilled && autoFill.missingFields.includes(CAPTION_MISSING_RENT_LABEL);
  const sharedHandledRef = useRef(false);
  const { runAutoFill, applyLocalCaption } = autoFill;
  useEffect(() => {
    // Arrived via "Share from TikTok": parse the caption right away.
    if (sharedHandledRef.current) return;
    if (!sharedTikTokUrl && !sharedText) return;
    sharedHandledRef.current = true;
    if (sharedTikTokUrl) void runAutoFill(sharedTikTokUrl, sharedText);
    else applyLocalCaption(sharedText);
  }, [sharedTikTokUrl, sharedText, runAutoFill, applyLocalCaption]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault(); setError("");
    // Same parser as the API: a non-numeric or negative amount never leaves the form.
    const fee = parseViewingFeeKes(viewingFee);
    if (!fee.ok) { setError(fee.message); return; }
    try {
      await onSave({
        title,
        description,
        unitType,
        eldoretArea: area,
        county,
        city,
        monthlyRentKes: Number(rent),
        depositKes: Number(deposit || 0),
        viewingFeeKes: fee.value ?? null,
        tiktokVideoUrl: tiktokUrl,
        // Attach the imported TikTok MP4 like a manual upload (plus the
        // canonical link, which the server re-verifies and audits).
        videoUrl: tiktokUrl.trim() ? videoUrl : "",
        thumbnailUrl: tiktokUrl.trim() ? coverUrl : "",
        tiktokImport: Boolean(videoUrl && tiktokUrl.trim()),
        callPhone,
        whatsappPhone,
        amenities: amenities.split(",").map((item) => item.trim()).filter(Boolean),
      });
    } catch (err) { setError(errorText(err)); }
  };

  return (
    <form onSubmit={submit} className={`${card} space-y-4`}>
      <div><h2 className="text-base font-extrabold text-slate-900">{initial ? `Edit ${initial.listingCode}` : "Post Unit"}</h2><p className="mt-1 text-xs text-slate-500">TikTok video link only. No file uploads. Paste the link and tap Auto-fill &amp; import video: the clean MP4 is stored for this listing, and the server verifies the video and checks the handle, location, rent and scam signals.</p></div>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={LISTING_TITLE_LABEL}><input className={field} required minLength={4} maxLength={140} placeholder={LISTING_TITLE_PLACEHOLDER} value={title} onChange={(e) => { autoFill.markTouched("title"); setTitle(e.target.value); }} /></Field>
        <Field label="Unit type"><select className={field} value={unitType} onChange={(e) => { autoFill.markTouched("unitType"); setUnitType(e.target.value); }}>{UNIT_TYPES.map((type) => <option key={type} value={type}>{UNIT_TYPE_LABELS[type]}</option>)}</select></Field>
        <Field label={LISTING_LANDMARK_LABEL}>
          <select className={field} value={area} onChange={(e) => { autoFill.markTouched("eldoretArea"); setArea(e.target.value); }}>{ELDORET_AREAS.map((item) => <option key={item} value={item}>{item}</option>)}</select>
        </Field>
        <div className="sm:col-span-2 -mt-1 space-y-1 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
          <p className="text-[11px] font-bold text-amber-900">{LISTING_LANDMARK_PLACEHOLDER}</p>
          <p className="text-[11px] text-amber-800">{LISTING_LANDMARK_HELPER}</p>
        </div>
        <Field label="County"><input className={field} required maxLength={80} value={county} onChange={(e) => setCounty(e.target.value)} /></Field>
        <Field label="City"><input className={field} required maxLength={80} value={city} onChange={(e) => setCity(e.target.value)} /></Field>
        <Field label="Monthly rent (KES)"><input className={rentMissingAfterAutoFill ? `${field} border-amber-400 ring-2 ring-amber-400` : field} aria-invalid={rentMissingAfterAutoFill || undefined} required type="number" min={1000} max={2000000} value={rent} onChange={(e) => { autoFill.markTouched("monthlyRentKes"); setRent(e.target.value); }} /></Field>
        <Field label="Deposit (KES)"><input className={field} type="number" min={0} max={5000000} value={deposit} onChange={(e) => { autoFill.markTouched("depositKes"); setDeposit(e.target.value); }} /></Field>
        <Field label={VIEWING_FEE_LABEL}>
          <input
            className={field}
            name={VIEWING_FEE_FIELD}
            type="number"
            inputMode="numeric"
            min={0}
            step={50}
            placeholder={VIEWING_FEE_PLACEHOLDER}
            value={viewingFee}
            onChange={(e) => { autoFill.markTouched("viewingFeeKes"); setViewingFee(e.target.value); }}
          />
        </Field>
        <div className="sm:col-span-2 -mt-1 space-y-1 rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
          <p className="text-[11px] font-semibold text-emerald-900">{VIEWING_FEE_HELPER}</p>
          <p className="text-[11px] font-bold text-emerald-800">
            {feePreview ? `Public listing will show: ${feePreview}` : "Public listing will show: Viewing fee charges apply"}
          </p>
        </div>
        <Field label="Call phone"><input className={field} required inputMode="tel" value={callPhone} onChange={(e) => setCallPhone(e.target.value)} /></Field>
        <Field label="WhatsApp number"><input className={field} required inputMode="tel" value={whatsappPhone} onChange={(e) => setWhatsappPhone(e.target.value)} /></Field>
      </div>
      <Field label="TikTok video URL"><input className={field} required type="url" placeholder="https://vm.tiktok.com/… or https://www.tiktok.com/@page/video/…" value={tiktokUrl} onChange={(e) => autoFill.handleUrlChange(e.target.value, setTiktokUrl)} /></Field>
      <div className="flex flex-wrap items-center gap-2">
        <TikTokAutoFillButton
          onClick={() => void autoFill.runAutoFill(tiktokUrl)}
          disabled={!tiktokUrl.trim()}
          busy={autoFill.autoFillBusy}
          importing={autoFill.importState === "importing"}
        />
        <span className="text-[11px] text-slate-500">Extracts the watermark-free MP4 for this listing and fills Title, unit type, rent, area and landmark. Fields you already edited are kept.</span>
      </div>
      <p className="text-[11px] text-slate-500">{TIKTOK_IMPORT_FEE_NOTE}</p>
      {importedVideo?.videoUrl ? (
        <div className="space-y-1 rounded-xl bg-emerald-50 p-2 ring-1 ring-emerald-200">
          <p className="text-[11px] font-bold text-emerald-900">✓ {TIKTOK_IMPORT_SUCCESS}</p>
          <video
            src={importedVideo.videoUrl}
            poster={importedVideo.coverUrl || undefined}
            muted
            playsInline
            controls
            preload="metadata"
            className="h-40 w-full rounded-lg bg-black object-contain"
          />
        </div>
      ) : null}
      {tiktokUrl.trim() && !videoUrl && autoFill.importState !== "importing" ? (
        <p className="rounded-xl bg-sky-50 p-3 text-[11px] font-semibold text-sky-900">
          {TIKTOK_IMPORT_PROGRESS} Tap Auto-fill &amp; import video to attach this walkthrough to the listing before you submit it.
        </p>
      ) : null}
      <TikTokAutoFillBanner
        show={autoFill.autoFilled}
        missingFields={autoFill.missingFields}
        estateNote={autoFill.estateNote}
        warning={autoFill.autoFillWarning}
        error={autoFill.autoFillError}
        importState={autoFill.importState}
      />
      <Field label="Description">
        <textarea
          className={field}
          rows={3}
          maxLength={2000}
          placeholder="Landmark, distance to the stage, water schedule, what is included…"
          value={description}
          onChange={(e) => { autoFill.markTouched("description"); setDescription(e.target.value); }}
        />
      </Field>
      <Field label="Amenities (comma separated)"><input className={field} value={amenities} onChange={(e) => setAmenities(e.target.value)} placeholder="Water 24/7, Parking, Balcony" /></Field>
      {error ? <p role="alert" className="text-sm font-semibold text-rose-700">{error}</p> : null}
      <div className="flex flex-wrap gap-2"><button type="submit" disabled={busy} className={primaryButton}>{busy ? "Auditing…" : submitLabel}</button>{onCancel ? <button type="button" onClick={onCancel} className={quietButton}>Cancel</button> : null}</div>
    </form>
  );
}
