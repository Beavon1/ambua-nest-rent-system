"use client";

/**
 * /marketplace — the agent side of the Eldoret video marketplace.
 *
 *  1. Register / edit the agent profile (phone, agency or scout name, Eldoret
 *     estates, ID / BRS reference). New profiles are `pending` until Beavon
 *     verifies them.
 *  2. Upload a walkthrough video (+ cover photo) straight to R2 and publish
 *     the listing. Verified agents go live instantly; others queue as pending.
 *  3. Manage own listings: mark taken / available, re-confirm, archive.
 */
import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AtSign, BadgeCheck, CheckCircle2, Clock3, Link2, ShieldAlert, Upload, Video } from "lucide-react";
import { api, card, errorText, field, Field, Pill, primaryButton, quietButton } from "@/components/ui-kit";
import { ELDORET_AREAS, UNIT_TYPE_LABELS, type UnitType } from "@/lib/marketplace/constants";
import { UNIT_CATEGORIES, UNIT_CATEGORY_LABELS, categoryFromStorageUnitType } from "@/lib/marketplace/unit-categories";
import { VISIBILITY_SCOPE_LABELS, type VisibilityScope } from "@/lib/marketplace/visibility";
import { computeFreshness } from "@/lib/marketplace/freshness";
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
  CAPTION_MISSING_RENT_LABEL,
  parseTikTokShareParams,
  type CaptionAutoFillPatch,
} from "@/lib/marketplace/caption-parser";
import { TikTokAutoFillBanner, TikTokAutoFillButton, useTikTokAutoFill } from "@/components/marketplace/TikTokAutoFill";
import { normalizeTikTokHandle, parseTikTokVideoLink, tiktokProfileUrl } from "@/lib/marketplace/tiktok";
import {
  TIKTOK_IMPORT_ENDPOINTS,
  TIKTOK_IMPORT_FEE_NOTE,
  TIKTOK_IMPORT_PROGRESS,
  TIKTOK_IMPORT_SUCCESS,
  type ImportedTikTokMedia,
} from "@/lib/marketplace/tiktok-import-contract";
import type { MarketplaceAgentRow, PropertyListingRow } from "@/db/schema";

interface AgentResponse {
  agent: MarketplaceAgentRow | null;
  isPlatformAdmin: boolean;
  stats: { total: number; live: number; pending: number; taken: number };
}

interface PresignResponse {
  uploadUrl: string;
  method: "PUT";
  headers: Record<string, string>;
  key: string;
  publicUrl: string;
  maxBytes: number;
}

const AMENITY_SUGGESTIONS = ["Water 24/7", "Prepaid token", "Tiled", "Parking", "Secure compound", "Wi-Fi ready", "Balcony", "Hot shower", "Near stage", "CCTV"];

function fmtDate(value: string | Date | null | undefined): string {
  if (!value) return "";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "" : date.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

export function AgentWorkspace({ actorName }: { actorName: string }) {
  const [data, setData] = useState<AgentResponse | null>(null);
  const [listings, setListings] = useState<PropertyListingRow[]>([]);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<"listings" | "new" | "profile">("listings");
  // Web Share Target payload ("Share from TikTok" → Ambua Nest Realty).
  const [sharedPayload, setSharedPayload] = useState<{ tiktokUrl: string; sharedText: string } | null>(null);
  const sharedCapturedRef = useRef(false);
  const sharedOpenedRef = useRef(false);

  const refresh = useCallback(async () => {
    try {
      const [agent, mine] = await Promise.all([api<AgentResponse>("/api/marketplace/agents"), api<{ listings: PropertyListingRow[] }>("/api/marketplace/listings")]);
      setData(agent);
      setListings(mine.listings);
      if (!agent.agent) setTab("profile");
    } catch (err) {
      setError(errorText(err));
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the agent profile + listings
    void refresh();
  }, [refresh]);

  const agent = data?.agent ?? null;

  useEffect(() => {
    // Shared from TikTok (PWA Web Share Target): remember the link/text and
    // drop the params so a refresh does not re-open a fresh form. The effect
    // below opens "+ New video listing" once the agent profile has loaded.
    if (sharedCapturedRef.current) return;
    sharedCapturedRef.current = true;
    const shared = parseTikTokShareParams(new URLSearchParams(window.location.search));
    if (!shared.isShared) return;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time mount capture of the share payload
    setSharedPayload({ tiktokUrl: shared.tiktokUrl, sharedText: shared.sharedText });
    window.history.replaceState({}, "", window.location.pathname);
  }, []);

  useEffect(() => {
    if (!sharedPayload || sharedOpenedRef.current) return;
    if (!agent || agent.verificationStatus === "suspended") return;
    sharedOpenedRef.current = true;
    // eslint-disable-next-line react-hooks/set-state-in-effect -- open the form once, when the profile arrives
    setTab("new");
  }, [sharedPayload, agent]);

  return (
    <div className="space-y-4">
      <header className={`${card} flex flex-wrap items-center justify-between gap-3`}>
        <div>
          <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-forest">Eldoret Video Marketplace</p>
          <h1 className="text-lg font-extrabold text-slate-900">Agent workspace</h1>
          <p className="text-xs text-slate-500">{actorName}</p>
        </div>
        {agent ? <StatusPill status={agent.verificationStatus} /> : <Pill tone="neutral">No agent profile yet</Pill>}
      </header>

      {error ? <p className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}

      {agent && agent.verificationStatus !== "verified" ? (
        <div className={`${card} flex items-start gap-3 border-amber-200 bg-amber-50`}>
          <ShieldAlert className="mt-0.5 h-5 w-5 shrink-0 text-amber-700" />
          <div className="text-sm text-amber-900">
            <p className="font-bold">{agent.verificationStatus === "suspended" ? "Profile suspended" : "Awaiting verification by Ambua Nest Realty"}</p>
            <p className="text-xs">
              {agent.verificationStatus === "suspended"
                ? "Your listings are hidden from the public feed. Contact +254 722 712 935."
                : "You can upload and save listings now — they go live automatically the moment Beavon Atambo approves your profile."}
            </p>
            {agent.verificationNote ? <p className="mt-1 text-xs italic">Note: {agent.verificationNote}</p> : null}
          </div>
        </div>
      ) : null}

      <nav className="flex gap-2 overflow-x-auto">
        <TabButton active={tab === "listings"} onClick={() => setTab("listings")}>My listings ({listings.length})</TabButton>
        <TabButton active={tab === "new"} onClick={() => setTab("new")} disabled={!agent || agent.verificationStatus === "suspended"}>+ New video listing</TabButton>
        <TabButton active={tab === "profile"} onClick={() => setTab("profile")}>{agent ? "Agent profile" : "Register as agent"}</TabButton>
      </nav>

      {tab === "profile" ? <AgentProfileForm agent={agent} onSaved={() => { void refresh(); setTab("listings"); }} /> : null}
      {tab === "new" && agent ? <NewListingForm onCreated={() => { void refresh(); setTab("listings"); }} sharedTikTokUrl={sharedPayload?.tiktokUrl ?? ""} sharedText={sharedPayload?.sharedText ?? ""} /> : null}
      {tab === "listings" ? <MyListings listings={listings} onChanged={refresh} hasAgent={Boolean(agent)} onCreate={() => setTab(agent ? "new" : "profile")} /> : null}
    </div>
  );
}

function TabButton({ active, onClick, disabled, children }: { active: boolean; onClick: () => void; disabled?: boolean; children: React.ReactNode }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-bold transition disabled:opacity-40 ${active ? "bg-forest text-white" : "border border-hairline-strong bg-white text-slate-700"}`}
    >
      {children}
    </button>
  );
}

export function StatusPill({ status }: { status: string }) {
  if (status === "verified") return <Pill tone="good"><BadgeCheck className="mr-1 h-3.5 w-3.5" /> Verified Eldoret Agent</Pill>;
  if (status === "suspended") return <Pill tone="bad">Suspended</Pill>;
  return <Pill tone="warn"><Clock3 className="mr-1 h-3.5 w-3.5" /> Pending verification</Pill>;
}

function AgentProfileForm({ agent, onSaved }: { agent: MarketplaceAgentRow | null; onSaved: () => void }) {
  const [fullName, setFullName] = useState(agent?.fullName ?? "");
  const [agencyName, setAgencyName] = useState(agent?.agencyName ?? "");
  const [phone, setPhone] = useState(agent?.phone ? `+${agent.phone}` : "");
  const [whatsappPhone, setWhatsappPhone] = useState(agent?.whatsappPhone ? `+${agent.whatsappPhone}` : "");
  const [idOrBrsRef, setIdOrBrsRef] = useState(agent?.idOrBrsRef ?? "");
  const [areas, setAreas] = useState<string[]>(agent?.eldoretAreas ?? []);
  const [tiktok, setTiktok] = useState(agent?.tiktokHandle ? `@${agent.tiktokHandle}` : "");
  const [busy, setBusy] = useState(false);
  const tiktokUnlocked = agent?.verificationStatus === "verified";
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    setMessage("");
    try {
      const result = await api<{ agent: MarketplaceAgentRow; reverify?: boolean }>("/api/marketplace/agents", {
        method: "POST",
        // TikTok is only sent once verified; the server enforces the same rule.
        body: JSON.stringify({ fullName, agencyName, phone, whatsappPhone, idOrBrsRef, eldoretAreas: areas, ...(tiktokUnlocked ? { tiktokHandle: tiktok } : {}) }),
      });
      setMessage(result.agent.verificationStatus === "verified" ? "Profile saved — you are verified." : "Profile saved. Ambua Nest Realty will verify you shortly.");
      onSaved();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form onSubmit={submit} className={`${card} space-y-3`}>
      <h2 className="text-base font-extrabold text-slate-900">{agent ? "Agent profile" : "Register as an Eldoret agent"}</h2>
      <p className="text-xs text-slate-500">Only verified agents appear on www.ambuanestrealty.co.ke/houses. Verification protects tenants from fake listings and protects your reputation.</p>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label="Your full name"><input className={field} value={fullName} onChange={(e) => setFullName(e.target.value)} required minLength={2} maxLength={120} /></Field>
        <Field label="Agency / scout name"><input className={field} value={agencyName} onChange={(e) => setAgencyName(e.target.value)} placeholder="e.g. Ambua Nest Realty" maxLength={120} /></Field>
        <Field label="Phone (shown to tenants)"><input className={field} value={phone} onChange={(e) => setPhone(e.target.value)} placeholder="0712 345 678" inputMode="tel" required /></Field>
        <Field label="WhatsApp number (if different)"><input className={field} value={whatsappPhone} onChange={(e) => setWhatsappPhone(e.target.value)} placeholder="Same as phone" inputMode="tel" /></Field>
        <Field label="National ID or Business Registration (BRS) number">
          <input className={field} value={idOrBrsRef} onChange={(e) => setIdOrBrsRef(e.target.value)} placeholder="ID 12345678 or BN-XXXXXXX" required minLength={3} maxLength={60} />
        </Field>
      </div>
      {agent ? (
        <div className="rounded-xl border border-hairline-strong p-3">
          <Field label="TikTok username">
            <input
              className={field}
              value={tiktok}
              onChange={(e) => setTiktok(e.target.value)}
              placeholder="@ambuanestrealty"
              maxLength={120}
              disabled={!tiktokUnlocked}
            />
          </Field>
          <p className="mt-2 text-[11px] text-slate-500">
            {tiktokUnlocked
              ? "Connect your TikTok so tenants can follow you. Your profile button appears on every listing and your walkthroughs can be posted straight from TikTok."
              : "TikTok connects once Ambua Nest Realty verifies your profile."}
          </p>
          {tiktokUnlocked && normalizeTikTokHandle(tiktok) ? (
            <a href={tiktokProfileUrl(normalizeTikTokHandle(tiktok))} target="_blank" rel="noopener noreferrer" className="mt-1 inline-flex items-center gap-1 text-[11px] font-bold text-forest">
              <AtSign className="h-3 w-3" /> Preview {tiktokProfileUrl(normalizeTikTokHandle(tiktok)).replace("https://www.tiktok.com/", "")}
            </a>
          ) : null}
        </div>
      ) : null}
      <div>
        <p className="mb-1 text-xs font-semibold text-slate-600">Eldoret estates you operate in</p>
        <div className="flex flex-wrap gap-2">
          {ELDORET_AREAS.map((area) => {
            const active = areas.includes(area);
            return (
              <button
                key={area}
                type="button"
                onClick={() => setAreas((prev) => (active ? prev.filter((a) => a !== area) : [...prev, area]))}
                className={`rounded-full border px-3 py-1.5 text-xs font-bold ${active ? "border-forest bg-forest text-white" : "border-hairline-strong bg-white text-slate-700"}`}
              >
                {area}
              </button>
            );
          })}
        </div>
      </div>
      {error ? <p className="text-sm font-semibold text-rose-600">{error}</p> : null}
      {message ? <p className="text-sm font-semibold text-emerald-700">{message}</p> : null}
      <button type="submit" disabled={busy || !areas.length} className={primaryButton}>{busy ? "Saving…" : agent ? "Save profile" : "Submit for verification"}</button>
    </form>
  );
}

async function uploadToR2(file: File, kind: "video" | "image", onProgress: (pct: number) => void): Promise<string> {
  const presign = await api<PresignResponse>("/api/marketplace/uploads/presign", {
    method: "POST",
    body: JSON.stringify({ kind, contentType: file.type, sizeBytes: file.size, fileName: file.name }),
  });
  await new Promise<void>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open("PUT", presign.uploadUrl);
    for (const [key, value] of Object.entries(presign.headers)) xhr.setRequestHeader(key, value);
    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable) onProgress(Math.round((event.loaded / event.total) * 100));
    };
    xhr.onload = () => (xhr.status >= 200 && xhr.status < 300 ? resolve() : reject(new Error(`Upload failed (${xhr.status}). Try again.`)));
    xhr.onerror = () => reject(new Error("Upload failed. Check your connection and try again."));
    xhr.send(file);
  });
  return presign.publicUrl;
}

function NewListingForm({ onCreated, sharedTikTokUrl = "", sharedText = "" }: { onCreated: () => void; sharedTikTokUrl?: string; sharedText?: string }) {
  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [unitType, setUnitType] = useState<string>("BEDSITTER");
  const [visibilityScope, setVisibilityScope] = useState<VisibilityScope>("PUBLIC");
  const [draft, setDraft] = useState(false);
  const [area, setArea] = useState<string>(ELDORET_AREAS[0]);
  const [rent, setRent] = useState("");
  const [deposit, setDeposit] = useState("");
  const [viewingFee, setViewingFee] = useState("");
  const parsedFee = parseViewingFeeKes(viewingFee);
  // Live preview of exactly what the public feed will say.
  const feePreview = parsedFee.ok ? formatViewingFeeNotice(parsedFee.value) : null;
  const [amenities, setAmenities] = useState<string[]>([]);
  const [videoUrl, setVideoUrl] = useState("");
  const [source, setSource] = useState<"upload" | "tiktok">(sharedTikTokUrl ? "tiktok" : "upload");
  const [tiktokUrl, setTiktokUrl] = useState(sharedTikTokUrl);
  // The clean MP4 the import endpoint stored for this listing. It is attached
  // exactly like a manual upload, so the public feed plays our native player.
  const [importedVideo, setImportedVideo] = useState<ImportedTikTokMedia | null>(null);
  const [thumbnailUrl, setThumbnailUrl] = useState("");
  const [videoPct, setVideoPct] = useState<number | null>(null);
  const [thumbPct, setThumbPct] = useState<number | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState("");
  const [storage, setStorage] = useState<{ configured: boolean } | null>(null);

  // "Auto-fill from TikTok caption" — the manual upload/paste flow stays
  // exactly as it was; the patch only fills fields not yet edited.
  const autoFill = useTikTokAutoFill({
    endpoint: "/api/marketplace/parse-tiktok",
    importEndpoint: TIKTOK_IMPORT_ENDPOINTS.marketplace,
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
      if (patch.unitType !== undefined) setUnitType(categoryFromStorageUnitType(patch.unitType) || patch.unitType);
      if (patch.eldoretArea !== undefined) setArea(patch.eldoretArea);
      if (patch.monthlyRentKes !== undefined) setRent(String(patch.monthlyRentKes));
      if (patch.depositKes !== undefined) setDeposit(String(patch.depositKes));
      if (patch.viewingFeeKes !== undefined) setViewingFee(String(patch.viewingFeeKes));
      if (patch.description !== undefined) setDescription(patch.description);
    },
    isEmptyForm: () => !title.trim() && !rent.trim() && !viewingFee.trim(),
    onVideoImported: (media) => {
      setImportedVideo(media);
      // Use the imported cover as the poster unless a photo was uploaded.
      if (media.coverUrl) setThumbnailUrl((current) => current || media.coverUrl);
    },
    // A different/cleared link must not keep this post's MP4 on the listing.
    onVideoCleared: () => setImportedVideo(null),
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

  useEffect(() => {
    api<{ configured: boolean }>("/api/marketplace/uploads/presign").then(setStorage).catch(() => setStorage({ configured: false }));
  }, []);

  const handleFile = async (file: File | undefined, kind: "video" | "image") => {
    if (!file) return;
    setError("");
    const setPct = kind === "video" ? setVideoPct : setThumbPct;
    setPct(0);
    try {
      const url = await uploadToR2(file, kind, setPct);
      if (kind === "video") setVideoUrl(url);
      else setThumbnailUrl(url);
      setPct(100);
    } catch (err) {
      setError(errorText(err));
      setPct(null);
    }
  };

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setError("");
    // Same parser as the API so a negative/junk amount is caught before upload.
    const fee = parseViewingFeeKes(viewingFee);
    if (!fee.ok) {
      setError(fee.message);
      setBusy(false);
      return;
    }
    try {
      const created = await api<{ listing: PropertyListingRow; published: boolean; message: string }>("/api/marketplace/listings", {
        method: "POST",
        // One walkthrough per listing: the R2 upload OR the pasted TikTok link (the server parses the link).
        body: JSON.stringify({
          title,
          description,
          unitType,
          unitCategory: unitType,
          visibilityScope,
          draft,
          eldoretArea: area,
          monthlyRentKes: Number(rent),
          depositKes: Number(deposit) || 0,
          viewingFeeKes: fee.value ?? null,
          // The imported TikTok MP4 rides along exactly like a manual upload,
          // plus the canonical link for attribution and the Anti-Scam Audit.
          ...(source === "tiktok"
            ? {
                videoUrl: importedVideo?.videoUrl ?? "",
                tiktokVideoUrl: tiktokUrl.trim(),
                tiktokImport: Boolean(importedVideo?.videoUrl),
              }
            : { videoUrl, tiktokVideoUrl: "" }),
          thumbnailUrl,
          amenities,
        }),
      });
      setResult(created.message);
      setTimeout(onCreated, 1200);
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };

  // Video-first: adding a TikTok link alone is not a published walkthrough any
  // more — the MP4 has to be imported (or the listing saved as a draft).
  const hasTikTokLink = tiktokUrl.trim().length > 0;
  const hasImportedWalkthrough = Boolean(importedVideo?.videoUrl);
  const hasWalkthrough =
    source === "tiktok" ? hasTikTokLink && (hasImportedWalkthrough || draft) : Boolean(videoUrl);
  const canSubmit = Boolean(hasWalkthrough && title.length >= 4 && Number(rent) >= 1000);
  const importPending = source === "tiktok" && hasTikTokLink && !hasImportedWalkthrough;

  return (
    <form onSubmit={submit} className={`${card} space-y-3`}>
      <h2 className="text-base font-extrabold text-slate-900">New video listing</h2>
      <p className="text-xs text-slate-500">Film a 30–90 second vertical walkthrough on your phone: gate → compound → door → every room → water point. Single rooms are not accepted.</p>

      <div className="flex gap-2">
        <TabButton active={source === "upload"} onClick={() => setSource("upload")}>Upload video</TabButton>
        <TabButton active={source === "tiktok"} onClick={() => setSource("tiktok")}>Paste TikTok video link</TabButton>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        {source === "upload" ? (
          <label className={`${card} flex cursor-pointer flex-col items-center justify-center gap-2 border-dashed p-6 text-center hover:bg-group`}>
            <Video className="h-7 w-7 text-forest" />
            <span className="text-sm font-bold text-slate-800">{videoUrl ? "Video uploaded ✓" : "Upload walkthrough video"}</span>
            <span className="text-[11px] text-slate-500">MP4 / WebM / MOV · up to 200 MB</span>
            {videoPct !== null && videoPct < 100 ? <Progress pct={videoPct} /> : null}
            <input type="file" accept="video/mp4,video/webm,video/quicktime" className="hidden" onChange={(e) => void handleFile(e.target.files?.[0], "video")} />
          </label>
        ) : (
          <TikTokLinkField
            value={tiktokUrl}
            onChange={(value) => autoFill.handleUrlChange(value, setTiktokUrl)}
            onAutoFill={() => void autoFill.runAutoFill(tiktokUrl)}
            autoFillBusy={autoFill.autoFillBusy}
            importing={autoFill.importState === "importing"}
            importedVideo={importedVideo}
          />
        )}
        <label className={`${card} flex cursor-pointer flex-col items-center justify-center gap-2 border-dashed p-6 text-center hover:bg-group`}>
          <Upload className="h-7 w-7 text-forest" />
          <span className="text-sm font-bold text-slate-800">
            {importedVideo?.coverUrl && thumbnailUrl === importedVideo.coverUrl
              ? "Cover imported from TikTok ✓"
              : thumbnailUrl
                ? "Cover photo uploaded ✓"
                : "Cover photo (optional)"}
          </span>
          <span className="text-[11px] text-slate-500">JPG / WebP · up to 8 MB</span>
          {thumbPct !== null && thumbPct < 100 ? <Progress pct={thumbPct} /> : null}
          <input type="file" accept="image/jpeg,image/webp" className="hidden" onChange={(e) => void handleFile(e.target.files?.[0], "image")} />
        </label>
      </div>
      {source === "upload" && storage && !storage.configured ? (
        <div className="rounded-xl bg-amber-50 p-3 text-xs text-amber-900">
          <p className="font-bold">Media storage is not configured on this server yet.</p>
          <p>Until R2 is set up you can paste a direct https video link below.</p>
          <input className={`${field} mt-2`} value={videoUrl} onChange={(e) => setVideoUrl(e.target.value)} placeholder="https://…/walkthrough.mp4" />
        </div>
      ) : null}
      <TikTokAutoFillBanner
        show={autoFill.autoFilled}
        missingFields={autoFill.missingFields}
        estateNote={autoFill.estateNote}
        warning={autoFill.autoFillWarning}
        error={autoFill.autoFillError}
        importState={autoFill.importState}
      />
      {importPending && autoFill.importState !== "error" ? (
        <p className="rounded-xl bg-sky-50 p-3 text-xs font-semibold text-sky-900">
          {TIKTOK_IMPORT_PROGRESS} Tap <span className="font-bold">Auto-fill &amp; import video</span> so this walkthrough plays in our own player
          instead of a TikTok frame.
        </p>
      ) : null}

      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={LISTING_TITLE_LABEL}><input className={field} value={title} onChange={(e) => { autoFill.markTouched("title"); setTitle(e.target.value); }} placeholder={LISTING_TITLE_PLACEHOLDER} required minLength={4} maxLength={140} /></Field>
        <Field label="Unit type">
          <select className={field} value={unitType} onChange={(e) => { autoFill.markTouched("unitType"); setUnitType(e.target.value); }}>
            {UNIT_CATEGORIES.map((type) => <option key={type} value={type}>{UNIT_CATEGORY_LABELS[type]}</option>)}
          </select>
        </Field>
        <Field label="Who can see this listing">
          <select className={field} value={visibilityScope} onChange={(e) => setVisibilityScope(e.target.value as VisibilityScope)}>
            {(Object.keys(VISIBILITY_SCOPE_LABELS) as VisibilityScope[]).map((scope) => (
              <option key={scope} value={scope}>{VISIBILITY_SCOPE_LABELS[scope]}</option>
            ))}
          </select>
        </Field>
        <label className="flex items-center gap-2 text-xs font-semibold text-slate-700 sm:col-span-2">
          <input type="checkbox" checked={draft} onChange={(e) => setDraft(e.target.checked)} />
          Save as draft for now (video-first: publishing needs the imported or uploaded walkthrough video; a TikTok link alone saves as a draft)
        </label>
        <Field label={LISTING_LANDMARK_LABEL}>
          <select className={field} value={area} onChange={(e) => { autoFill.markTouched("eldoretArea"); setArea(e.target.value); }}>
            {ELDORET_AREAS.map((name) => <option key={name} value={name}>{name}</option>)}
          </select>
        </Field>
        <div className="sm:col-span-2 -mt-1 space-y-1 rounded-xl bg-amber-50 p-3 ring-1 ring-amber-200">
          <p className="text-[11px] font-bold text-amber-900">{LISTING_LANDMARK_PLACEHOLDER}</p>
          <p className="text-[11px] text-amber-800">{LISTING_LANDMARK_HELPER}</p>
        </div>
        <Field label="Monthly rent (KES)"><input className={rentMissingAfterAutoFill ? `${field} border-amber-400 ring-2 ring-amber-400` : field} aria-invalid={rentMissingAfterAutoFill || undefined} value={rent} onChange={(e) => { autoFill.markTouched("monthlyRentKes"); setRent(e.target.value); }} inputMode="numeric" placeholder="12000" required /></Field>
        <Field label="Deposit (KES)"><input className={field} value={deposit} onChange={(e) => { autoFill.markTouched("depositKes"); setDeposit(e.target.value); }} inputMode="numeric" placeholder="12000" /></Field>
        <Field label={VIEWING_FEE_LABEL}>
          <input
            className={field}
            name={VIEWING_FEE_FIELD}
            value={viewingFee}
            onChange={(e) => { autoFill.markTouched("viewingFeeKes"); setViewingFee(e.target.value); }}
            inputMode="numeric"
            type="number"
            min={0}
            step={50}
            placeholder={VIEWING_FEE_PLACEHOLDER}
          />
        </Field>
        <div className="space-y-1 rounded-xl bg-emerald-50 p-3 ring-1 ring-emerald-200">
          <p className="text-[11px] font-semibold text-emerald-900">{VIEWING_FEE_HELPER}</p>
          <p className="text-[11px] font-bold text-emerald-800">
            {feePreview ? `Public listing will show: ${feePreview}` : "Public listing will show: Viewing fee charges apply"}
          </p>
        </div>
      </div>
      <Field label="Description"><textarea className={field} rows={3} value={description} onChange={(e) => { autoFill.markTouched("description"); setDescription(e.target.value); }} maxLength={2000} placeholder="Landmarks, distance to the stage, water schedule, what is included…" /></Field>
      <div>
        <p className="mb-1 text-xs font-semibold text-slate-600">Amenities</p>
        <div className="flex flex-wrap gap-2">
          {AMENITY_SUGGESTIONS.map((item) => {
            const active = amenities.includes(item);
            return (
              <button key={item} type="button" onClick={() => setAmenities((prev) => (active ? prev.filter((a) => a !== item) : [...prev, item]))} className={`rounded-full border px-3 py-1.5 text-xs font-bold ${active ? "border-forest bg-forest text-white" : "border-hairline-strong bg-white text-slate-700"}`}>
                {item}
              </button>
            );
          })}
        </div>
      </div>
      {error ? <p className="text-sm font-semibold text-rose-600">{error}</p> : null}
      {result ? <p className="flex items-center gap-2 text-sm font-semibold text-emerald-700"><CheckCircle2 className="h-4 w-4" /> {result}</p> : null}
      <button type="submit" disabled={busy || !canSubmit} className={primaryButton}>{busy ? "Saving…" : draft ? "Save draft" : "Publish listing"}</button>
    </form>
  );
}

/**
 * Paste-a-link alternative to the R2 upload. Format is checked live; the server
 * re-validates the link, downloads the clean MP4, stores it in our bucket and
 * returns the native `videoUrl` the form attaches — so the walkthrough plays in
 * the website player and never in a TikTok iframe.
 */
function TikTokLinkField({
  value,
  onChange,
  onAutoFill,
  autoFillBusy,
  importing,
  importedVideo,
}: {
  value: string;
  onChange: (value: string) => void;
  onAutoFill?: () => void;
  autoFillBusy?: boolean;
  importing?: boolean;
  importedVideo?: ImportedTikTokMedia | null;
}) {
  const parsed = value.trim() ? parseTikTokVideoLink(value) : null;
  return (
    <div className={`${card} flex flex-col gap-2 p-4`}>
      <span className="flex items-center gap-2 text-sm font-bold text-slate-800"><Link2 className="h-4 w-4 text-forest" /> TikTok video link</span>
      <input
        className={field}
        value={value}
        onChange={(e) => onChange(e.target.value)}
        placeholder="https://www.tiktok.com/@you/video/7312345678901234567"
        inputMode="url"
        autoCapitalize="none"
        spellCheck={false}
      />
      <span className="text-[11px] text-slate-500">
        Post the walkthrough on TikTok, tap Share → Copy link and paste it here. Short links (vm.tiktok.com / vt.tiktok.com) work too — we download the clean MP4
        and the video plays in our own player, with no TikTok frame.
      </span>
      {onAutoFill ? (
        <div>
          <TikTokAutoFillButton onClick={onAutoFill} disabled={!value.trim()} busy={autoFillBusy} importing={importing} />
          <p className="mt-1 text-[11px] text-slate-500">
            Extracts the watermark-free MP4, stores it for this listing and fills Title, unit type, rent, area and landmark. Fields you already edited are kept.
          </p>
          <p className="mt-1 text-[11px] text-slate-500">{TIKTOK_IMPORT_FEE_NOTE}</p>
        </div>
      ) : null}
      {importing ? <Progress pct={70} /> : null}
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
      {parsed?.kind === "invalid" ? <span className="text-[11px] font-semibold text-rose-600">{parsed.error}</span> : null}
      {parsed && parsed.kind !== "invalid" ? <span className="text-[11px] font-semibold text-emerald-700">✓ TikTok link recognised. It is checked again when you publish.</span> : null}
    </div>
  );
}

function Progress({ pct }: { pct: number }) {
  return (
    <div className="h-1.5 w-full overflow-hidden rounded-full bg-slate-200">
      <div className="h-full bg-forest transition-all" style={{ width: `${pct}%` }} />
    </div>
  );
}

function MyListings({ listings, onChanged, hasAgent, onCreate }: { listings: PropertyListingRow[]; onChanged: () => Promise<void>; hasAgent: boolean; onCreate: () => void }) {
  const [busyId, setBusyId] = useState("");
  const [error, setError] = useState("");
  const act = async (id: string, action: string) => {
    setBusyId(id);
    setError("");
    try {
      await api(`/api/marketplace/listings/${id}`, { method: "PATCH", body: JSON.stringify({ action }) });
      await onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusyId("");
    }
  };
  const sorted = useMemo(() => [...listings].sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime()), [listings]);

  if (!sorted.length) {
    return (
      <div className={`${card} text-center`}>
        <Video className="mx-auto h-8 w-8 text-forest" />
        <p className="mt-2 text-sm font-bold text-slate-800">No listings yet</p>
        <p className="text-xs text-slate-500">{hasAgent ? "Upload your first walkthrough video." : "Register your agent profile to start listing."}</p>
        <button type="button" onClick={onCreate} className={`${primaryButton} mt-3`}>{hasAgent ? "New video listing" : "Register as agent"}</button>
      </div>
    );
  }

  return (
    <div className="space-y-3">
      {error ? <p className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}
      {sorted.map((listing) => (
        <div key={listing.id} className={`${card} flex flex-col gap-3 sm:flex-row`}>
          <div className="relative h-40 w-full shrink-0 overflow-hidden rounded-xl bg-slate-900 sm:h-32 sm:w-24">
            {listing.thumbnailUrl ? (
              // eslint-disable-next-line @next/next/no-img-element
              <img src={listing.thumbnailUrl} alt="" className="h-full w-full object-cover" />
            ) : listing.videoUrl ? (
              <video src={listing.videoUrl} muted playsInline preload="metadata" className="h-full w-full object-cover" />
            ) : listing.tiktokVideoId ? (
              <div className="flex h-full w-full items-center justify-center gap-1 bg-[#fe2c55] text-xs font-extrabold text-white">
                <AtSign className="h-4 w-4" /> TikTok
              </div>
            ) : null}
          </div>
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <span className="font-mono text-xs font-bold text-slate-500">{listing.listingCode}</span>
              <ModerationPill status={listing.moderationStatus} />
              <AvailabilityPill status={listing.availabilityStatus} />
            </div>
            <h3 className="mt-1 text-sm font-extrabold text-slate-900">{listing.title}</h3>
            <p className="text-xs text-slate-600">
              {formatListingLocation(UNIT_CATEGORY_LABELS[categoryFromStorageUnitType(listing.unitType) as keyof typeof UNIT_CATEGORY_LABELS] ?? UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType, listing.eldoretArea, extractApproximateLandmark(listing.title, listing.description))} · KES {listing.monthlyRentKes.toLocaleString("en-KE")}/month · {listing.viewsCount} views
            </p>
            <p className="text-[11px] font-bold text-amber-700">{formatViewingFeeNotice(listing.viewingFeeKes)}</p>
            <p className="text-[11px] text-slate-500">Last confirmed {fmtDate(listing.lastConfirmedAt)} · <span className={computeFreshness(listing.lastVerifiedAt ?? listing.lastConfirmedAt).bucket === "NEEDS_RECHECK" ? "font-bold text-amber-700" : "font-semibold text-emerald-700"}>{computeFreshness(listing.lastVerifiedAt ?? listing.lastConfirmedAt).label}</span>{listing.visibilityScope && listing.visibilityScope !== "PUBLIC" ? ` · ${VISIBILITY_SCOPE_LABELS[listing.visibilityScope as VisibilityScope]}` : ""}</p>
            <ViewingFeeEditor listing={listing} onChanged={onChanged} />
            {listing.moderationNote ? <p className="mt-1 text-[11px] italic text-amber-800">{listing.moderationNote}</p> : null}
            <div className="mt-2 flex flex-wrap gap-2">
              {listing.availabilityStatus !== "taken" ? (
                <button type="button" disabled={busyId === listing.id} onClick={() => void act(listing.id, "mark_taken")} className={quietButton}>Mark taken</button>
              ) : (
                <button type="button" disabled={busyId === listing.id} onClick={() => void act(listing.id, "mark_available")} className={quietButton}>Mark available</button>
              )}
              <button type="button" disabled={busyId === listing.id} onClick={() => void act(listing.id, "confirm")} className={quietButton}>Confirm still available ✓</button>
              {listing.moderationStatus !== "archived" ? (
                <button type="button" disabled={busyId === listing.id} onClick={() => { if (confirm(`Archive ${listing.listingCode}?`)) void act(listing.id, "archive"); }} className={`${quietButton} text-rose-700`}>Archive</button>
              ) : null}
              {listing.tiktokVideoUrl ? (
                <a href={listing.tiktokVideoUrl} target="_blank" rel="noopener noreferrer" className={quietButton}>Open on TikTok ↗</a>
              ) : null}
              {listing.moderationStatus === "live" ? (
                <a href={`/houses?code=${listing.listingCode}`} target="_blank" rel="noopener noreferrer" className={quietButton}>View on feed ↗</a>
              ) : null}
            </div>
          </div>
        </div>
      ))}
    </div>
  );
}

/**
 * Edit the optional viewing fee on an existing listing (PATCH action=update).
 * The public feed always says "Viewing fee charges apply"; this only decides
 * whether an exact KES figure is shown upfront.
 */
function ViewingFeeEditor({ listing, onChanged }: { listing: PropertyListingRow; onChanged: () => Promise<void> }) {
  const [value, setValue] = useState(listing.viewingFeeKes != null ? String(listing.viewingFeeKes) : "");
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  useEffect(() => {
    // Keep the field in step when a refresh returns a new stored amount.
    // eslint-disable-next-line react-hooks/set-state-in-effect -- mirror the loaded row
    setValue(listing.viewingFeeKes != null ? String(listing.viewingFeeKes) : "");
  }, [listing.viewingFeeKes]);

  const save = async () => {
    const fee = parseViewingFeeKes(value);
    if (!fee.ok) {
      setError(fee.message);
      return;
    }
    setSaving(true);
    setError("");
    setNotice("");
    try {
      await api(`/api/marketplace/listings/${listing.id}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "update", [VIEWING_FEE_FIELD]: fee.value ?? null }),
      });
      setNotice("Saved");
      await onChanged();
    } catch (err) {
      setError(errorText(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="mt-2 rounded-xl bg-group p-2.5">
      <label className="block">
        <span className="mb-1 block text-[11px] font-semibold text-slate-600">{VIEWING_FEE_LABEL}</span>
        <input
          className={field}
          name={VIEWING_FEE_FIELD}
          type="number"
          inputMode="numeric"
          min={0}
          step={50}
          placeholder={VIEWING_FEE_PLACEHOLDER}
          value={value}
          onChange={(event) => setValue(event.target.value)}
        />
      </label>
      <p className="mt-1 text-[10.5px] text-slate-500">{VIEWING_FEE_HELPER}</p>
      <div className="mt-1.5 flex flex-wrap items-center gap-2">
        <button type="button" disabled={saving} onClick={() => void save()} className={quietButton}>
          {saving ? "Saving…" : "Save viewing fee"}
        </button>
        {error ? <span className="text-[11px] font-semibold text-rose-600">{error}</span> : null}
        {notice ? <span className="text-[11px] font-semibold text-emerald-700">{notice}</span> : null}
      </div>
    </div>
  );
}

export function ModerationPill({ status }: { status: string }) {
  if (status === "live") return <Pill tone="good">Live</Pill>;
  if (status === "pending") return <Pill tone="warn">Pending approval</Pill>;
  if (status === "rejected") return <Pill tone="bad">Rejected</Pill>;
  return <Pill tone="neutral">Archived</Pill>;
}

export function AvailabilityPill({ status }: { status: string }) {
  if (status === "available") return <Pill tone="good">Available</Pill>;
  if (status === "reserved") return <Pill tone="warn">Reserved</Pill>;
  return <Pill tone="bad">Taken</Pill>;
}
