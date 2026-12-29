"use client";

/**
 * /marketplace/admin — Ambua Nest Realty's verification + moderation queue.
 *
 * Beavon approves / suspends Eldoret agents, moderates listings across every
 * agent, and sees house requests plus the WhatsApp auto-matcher log.
 */
import React, { useCallback, useEffect, useState } from "react";
import { BadgeCheck, Ban, CheckCircle2, Copy, KeyRound, MessageSquareText, RotateCcw } from "lucide-react";
import { api, apiErrorDetail, card, errorText, Pill, primaryButton, quietButton, type ApiErrorDetail } from "@/components/ui-kit";
import { UNIT_TYPE_LABELS, selectedAreaLabels, type UnitType } from "@/lib/marketplace/constants";
import type { HouseRequestRow, ListingPhoneHistoryRow, PropertyListingRow, WhatsappInboundLogRow } from "@/db/schema";
import type { AdminMarketplaceAgentDto } from "@/lib/marketplace/dto";
import { AvailabilityPill, ModerationPill, StatusPill } from "./AgentWorkspace";
import { BlacklistQueue, ReviewsModeration } from "./AdminTrustTabs";
import { ViewingBookingsPanel } from "./ViewingBookingsPanel";
import { BroadcastCampaignsPanel } from "@/components/notifications/BroadcastCampaignsPanel";

interface AgentsResponse {
  agents: Array<{ agent: AdminMarketplaceAgentDto; workspaceName: string | null; listingCount: number; liveCount: number }>;
  counts: { pending: number; verified: number; suspended: number };
  listingCounts: { pending: number; live: number };
}
interface ListingsResponse {
  listings: Array<{ listing: PropertyListingRow; agentName: string; agencyName: string; agentPhone: string; agentStatus: string; agentAccountType: string; trustedBypass: boolean; phoneHistory: ListingPhoneHistoryRow[] }>;
}
interface RequestsResponse {
  requests: HouseRequestRow[];
  inbound: WhatsappInboundLogRow[];
}
/** Successful PATCH …/agents/[id] response for password-reset actions. */
interface AgentResetResponse {
  ok?: boolean;
  delivery?: { sms: string; whatsapp: string };
  /** Present only for the temporary SKIP_SCOUT_LOGIN_OTP + trustedBypass flow. */
  resetToken?: string;
  resetUrl?: string;
  resetExpiresAt?: string;
  bypassActive?: boolean;
  message?: string;
}
/** Copyable one-time reset link surfaced to the admin after a reset action. */
interface ResetLinkState {
  agentName: string;
  agentPhone: string;
  url: string;
  expiresAt: string;
  bypassActive: boolean;
  delivery: { sms: string; whatsapp: string };
  message: string;
}

/** Copyable one-time activation link (24h, single use) minted for a scout. */
interface ActivationLinkState {
  agentName: string;
  agentPhone: string;
  url: string;
  expiresAt: string;
}
interface AgentActivationResponse {
  ok?: boolean;
  activationUrl?: string;
  activationExpiresAt?: string;
  deskPhone?: string;
  message?: string;
}

function fmt(value: string | Date | null | undefined): string {
  if (!value) return "—";
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? "—" : date.toLocaleString("en-KE", { dateStyle: "medium", timeStyle: "short" });
}

export function AdminQueue() {
  const [tab, setTab] = useState<"agents" | "listings" | "requests" | "viewings" | "reviews" | "blacklist" | "broadcast">("agents");
  const [viewingCount, setViewingCount] = useState(0);
  const [agents, setAgents] = useState<AgentsResponse | null>(null);
  const [listings, setListings] = useState<ListingsResponse | null>(null);
  const [requests, setRequests] = useState<RequestsResponse | null>(null);
  const [error, setError] = useState("");
  const [failure, setFailure] = useState<ApiErrorDetail | null>(null);
  const [busy, setBusy] = useState("");
  const [resetLink, setResetLink] = useState<ResetLinkState | null>(null);
  const [notice, setNotice] = useState("");
  const [copied, setCopied] = useState(false);
  const [activationLink, setActivationLink] = useState<ActivationLinkState | null>(null);
  const [activationCopied, setActivationCopied] = useState(false);

  const copyResetLink = async () => {
    if (!resetLink) return;
    try {
      await navigator.clipboard.writeText(resetLink.url);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2500);
    } catch {
      // Clipboard API can be blocked (permissions / insecure context); the
      // admin can still select the URL manually from the read-only input.
      setCopied(false);
    }
  };

  const copyActivationLink = async () => {
    if (!activationLink) return;
    try {
      await navigator.clipboard.writeText(activationLink.url);
      setActivationCopied(true);
      window.setTimeout(() => setActivationCopied(false), 2500);
    } catch {
      // Clipboard may be blocked; the read-only field still allows manual copy.
      setActivationCopied(false);
    }
  };

  /** Mints a fresh single-use activation link; previous links stop working at once. */
  const createActivationLink = async (id: string) => {
    setBusy(id);
    setNotice("");
    setActivationLink(null);
    try {
      const response = await api<AgentActivationResponse>(`/api/marketplace/admin/agents/${id}`, {
        method: "PATCH",
        body: JSON.stringify({ action: "activation_link" }),
      });
      const agentEntry = agents?.agents.find(({ agent }) => agent.id === id)?.agent;
      if (response.activationUrl) {
        setActivationLink({
          agentName: agentEntry?.fullName ?? "Scout",
          agentPhone: agentEntry?.whatsappPhone || agentEntry?.phone || "",
          url: response.activationUrl,
          expiresAt: response.activationExpiresAt ?? "",
        });
      }
      setNotice(response.message ?? "Activation link ready.");
      await refresh();
    } catch (err) {
      setNotice(errorText(err));
    } finally {
      setBusy("");
    }
  };

  const refresh = useCallback(async () => {
    try {
      const [a, l, r] = await Promise.all([
        api<AgentsResponse>("/api/marketplace/admin/agents"),
        api<ListingsResponse>("/api/marketplace/admin/listings"),
        api<RequestsResponse>("/api/marketplace/admin/house-requests?status=all"),
      ]);
      setAgents(a);
      setListings(l);
      setRequests(r);
      setError("");
      setFailure(null);
    } catch (err) {
      // Surface the API's HTTP status + structured message in the retry state.
      setFailure(apiErrorDetail(err));
      setError("");
    }
  }, []);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- initial load of the moderation queue
    void refresh();
  }, [refresh]);

  const agentAction = async (id: string, action: "verify" | "suspend" | "reset_pending" | "grant_trusted_bypass" | "revoke_trusted_bypass" | "reset_password") => {
    const note = action === "suspend" ? prompt("Reason for suspension (shown to the agent):") ?? "" : "";
    if (action === "suspend" && note === null) return;
    if (action === "reset_password" && !window.confirm("Send a one-time password reset code to this agent's SMS and WhatsApp?")) return;
    setBusy(id);
    setNotice("");
    if (action === "reset_password") setResetLink(null);
    try {
      const response = await api<AgentResetResponse>(`/api/marketplace/admin/agents/${id}`, { method: "PATCH", body: JSON.stringify({ action, note }) });
      const agentEntry = agents?.agents.find(({ agent }) => agent.id === id)?.agent;
      if (action === "reset_password") {
        if (response.resetUrl) {
          setResetLink({
            agentName: agentEntry?.fullName ?? "Scout",
            agentPhone: agentEntry?.phone ?? "",
            url: response.resetUrl,
            expiresAt: response.resetExpiresAt ?? "",
            bypassActive: Boolean(response.bypassActive),
            delivery: response.delivery ?? { sms: "unknown", whatsapp: "unknown" },
            message: response.message ?? "",
          });
        } else {
          // Non-bypassed scouts keep the normal OTP flow: no link is issued.
          setNotice(`${response.message ?? "A one-time reset code was sent to SMS and WhatsApp."} SMS: ${response.delivery?.sms ?? "?"} · WhatsApp: ${response.delivery?.whatsapp ?? "?"}. Grant Trusted Bypass (with SKIP_SCOUT_LOGIN_OTP=true) to get a copyable reset link.`);
        }
      }
      await refresh();
    } catch (err) {
      setError(errorText(err));
      setFailure(null);
    } finally {
      setBusy("");
    }
  };

  const listingAction = async (id: string, action: string) => {
    const note = action === "reject" ? prompt("Reason for rejection (shown to the agent):") ?? "" : "";
    setBusy(id);
    try {
      await api(`/api/marketplace/admin/listings/${id}`, { method: "PATCH", body: JSON.stringify({ action, note }) });
      await refresh();
    } catch (err) {
      setError(errorText(err));
      setFailure(null);
    } finally {
      setBusy("");
    }
  };

  const requestAction = async (id: string, status: "open" | "matched" | "closed") => {
    setBusy(id);
    try {
      await api("/api/marketplace/admin/house-requests", { method: "PATCH", body: JSON.stringify({ id, status }) });
      await refresh();
    } catch (err) {
      setError(errorText(err));
      setFailure(null);
    } finally {
      setBusy("");
    }
  };

  return (
    <div className="space-y-4">
      <header className={card}>
        <p className="text-[11px] font-bold uppercase tracking-[0.18em] text-forest">Eldoret Video Marketplace</p>
        <h1 className="text-lg font-extrabold text-slate-900">Verification & moderation queue</h1>
        <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-5">
          <Stat label="Agents pending" value={agents?.counts.pending ?? 0} tone="warn" />
          <Stat label="Agents verified" value={agents?.counts.verified ?? 0} tone="good" />
          <Stat label="Agents suspended" value={agents?.counts.suspended ?? 0} tone="bad" />
          <Stat label="Listings pending" value={agents?.listingCounts.pending ?? 0} tone="warn" />
          <Stat label="Listings live" value={agents?.listingCounts.live ?? 0} tone="good" />
        </div>
      </header>

      {failure ? (
        <div className="rounded-xl bg-rose-50 p-3 text-sm text-rose-700">
          <p className="font-bold">
            {failure.status > 0 ? `Request failed · HTTP ${failure.status}` : "Request failed"}
            {failure.code ? ` · ${failure.code}` : ""}
          </p>
          <p className="mt-0.5 break-words font-medium">{failure.message}</p>
          <button
            type="button"
            onClick={() => void refresh()}
            className="tap-target mt-2 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-rose-700"
          >
            Retry
          </button>
        </div>
      ) : null}

      {error ? <p className="rounded-xl bg-rose-50 p-3 text-sm font-semibold text-rose-700">{error}</p> : null}

      <nav className="flex gap-2 overflow-x-auto">
        {(["agents", "listings", "requests", "viewings", "reviews", "blacklist", "broadcast"] as const).map((key) => (
          <button key={key} type="button" onClick={() => setTab(key)} className={`shrink-0 rounded-full px-3.5 py-2 text-xs font-bold ${tab === key ? "bg-forest text-white" : "border border-hairline-strong bg-white text-slate-700"}`}>
            {key === "agents"
              ? `Agents (${agents?.agents.length ?? 0})`
              : key === "listings"
                ? `Listings (${listings?.listings.length ?? 0})`
                  : key === "requests"
                    ? `House requests (${requests?.requests.filter((r) => r.status === "open").length ?? 0} open)`
                    : key === "viewings"
                      ? `Viewing bookings (${viewingCount} active)`
                      : key === "reviews"
                    ? "Reviews"
                    : key === "broadcast"
                      ? "Broadcast & Campaigns"
                      : "Blacklist"}
          </button>
        ))}
      </nav>

      {tab === "agents" ? (
        <div className="space-y-3">
          {notice ? <p role="status" className="rounded-xl bg-emerald-50 p-3 text-sm font-semibold text-emerald-800">{notice}</p> : null}
          {resetLink ? (
            <div className={`${card} border-2 border-forest/40`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                  <KeyRound className="h-4 w-4 text-forest" /> One-time reset link · {resetLink.agentName}
                </h3>
                <button type="button" onClick={() => setResetLink(null)} className={quietButton}>Close</button>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                {resetLink.message} Single use · expires {fmt(resetLink.expiresAt)}.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  readOnly
                  value={resetLink.url}
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label="One-time scout password reset link"
                  className="min-w-0 flex-1 rounded-lg border border-hairline-strong bg-white px-2 py-1.5 font-mono text-[11px] text-slate-700"
                />
                <button type="button" onClick={() => void copyResetLink()} className={primaryButton}>
                  <Copy className="h-4 w-4" /> {copied ? "Copied!" : "Copy Reset Link"}
                </button>
                {resetLink.agentPhone ? (
                  <a
                    href={`https://wa.me/${resetLink.agentPhone}?text=${encodeURIComponent(`Ambua Nest Realty password reset: ${resetLink.url} (one-time, expires in 30 minutes).`)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={quietButton}
                  >
                    Send on WhatsApp
                  </a>
                ) : null}
              </div>
              <p className="mt-1.5 text-[11px] text-slate-500">Delivery attempt: SMS {resetLink.delivery.sms} · WhatsApp {resetLink.delivery.whatsapp}</p>
              {!resetLink.bypassActive ? (
                <p className="mt-2 rounded-lg bg-amber-50 p-2 text-[11px] font-semibold text-amber-800">
                  This link only completes for Trusted-Bypass scouts while SKIP_SCOUT_LOGIN_OTP=true. Other scouts must use their SMS/WhatsApp code — grant Trusted Bypass first if SMS is not wired.
                </p>
              ) : null}
            </div>
          ) : null}
          {activationLink ? (
            <div className={`${card} border-2 border-forest/40`}>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="flex items-center gap-1.5 text-sm font-extrabold text-slate-900">
                  <Copy className="h-4 w-4 text-forest" /> One-time activation link · {activationLink.agentName}
                </h3>
                <button type="button" onClick={() => setActivationLink(null)} className={quietButton}>Close</button>
              </div>
              <p className="mt-1 text-[11px] leading-relaxed text-slate-500">
                Single use · expires {fmt(activationLink.expiresAt)}. Sending a new link replaces this one.
              </p>
              <div className="mt-2 flex flex-wrap items-center gap-2">
                <input
                  readOnly
                  value={activationLink.url}
                  onFocus={(event) => event.currentTarget.select()}
                  aria-label="One-time scout activation link"
                  className="min-w-0 flex-1 rounded-lg border border-hairline-strong bg-white px-2 py-1.5 font-mono text-[11px] text-slate-700"
                />
                <button type="button" onClick={() => void copyActivationLink()} className={primaryButton}>
                  <Copy className="h-4 w-4" /> {activationCopied ? "Copied!" : "Copy Activation Link"}
                </button>
                {activationLink.agentPhone ? (
                  <a
                    href={`https://wa.me/${activationLink.agentPhone}?text=${encodeURIComponent(`Ambua Nest Realty: activate your Scout account by opening ${activationLink.url}. One-time link, valid for 24 hours. Questions? Call 0722712935.`)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={quietButton}
                  >
                    Send on WhatsApp
                  </a>
                ) : null}
              </div>
            </div>
          ) : null}
          {(agents?.agents ?? []).map(({ agent, workspaceName, listingCount, liveCount }) => (
            <div key={agent.id} className={`${card} flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between`}>
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h3 className="text-sm font-extrabold text-slate-900">{agent.fullName}</h3>
                  <StatusPill status={agent.verificationStatus} />
                  {agent.accountType === "scout_only" ? <Pill tone="neutral">Scout</Pill> : null}
                  {agent.trustedBypass ? <Pill tone="good">Trusted bypass</Pill> : null}
                  {agent.accountType === "scout_only" ? (
                    agent.phoneVerifiedAt
                      ? <Pill tone="good">Phone confirmed</Pill>
                      : <Pill tone="warn">Awaiting activation</Pill>
                  ) : null}
                </div>
                <p className="text-xs text-slate-600">{agent.agencyName || "Independent scout"} · workspace: {workspaceName ?? agent.agencyId}</p>
                <p className="text-xs text-slate-600">
                  <a className="font-semibold text-forest" href={`tel:+${agent.phone}`}>+{agent.phone}</a>
                  {" · "}
                  <a className="font-semibold text-forest" href={`https://wa.me/${agent.whatsappPhone || agent.phone}`} target="_blank" rel="noopener noreferrer">WhatsApp</a>
                  {" · "}ID/BRS: <span className="font-mono">{agent.idOrBrsRef || "—"}</span>
                </p>
                <p className="text-[11px] text-slate-500">Estates: {(agent.operatingEstates?.length ? agent.operatingEstates : agent.eldoretAreas).join(", ") || "—"} · {agent.primaryCounty}/{agent.primaryCity} · {listingCount} listing(s), {liveCount} live · registered {fmt(agent.createdAt)}</p>
                {agent.accountType === "scout_only" ? <p className="text-[11px] text-slate-500">TikTok: {agent.tiktokHandle ? `@${agent.tiktokHandle}` : "—"} · Allowed secondary pages: {agent.allowedSecondaryHandles.join(", ") || "—"}</p> : null}
                {agent.verifiedAt ? <p className="text-[11px] text-slate-500">Verified by {agent.verifiedBy} on {fmt(agent.verifiedAt)}</p> : null}
                {agent.phoneVerifiedAt ? <p className="text-[11px] text-emerald-700">Phone confirmed {fmt(agent.phoneVerifiedAt)}</p> : <p className="text-[11px] text-amber-700">Phone not confirmed yet</p>}
                {agent.verificationNote ? <p className="text-[11px] italic text-amber-800">{agent.verificationNote}</p> : null}
              </div>
              <div className="flex shrink-0 flex-wrap gap-2">
                {agent.verificationStatus !== "verified" ? (
                  <button type="button" disabled={busy === agent.id} onClick={() => void agentAction(agent.id, "verify")} className={primaryButton}><BadgeCheck className="h-4 w-4" /> {agent.accountType === "scout_only" ? "Verify Scout" : "Verify"}</button>
                ) : null}
                {agent.accountType === "scout_only" && agent.verificationStatus === "verified" ? (
                  <button type="button" disabled={busy === agent.id} onClick={() => void agentAction(agent.id, agent.trustedBypass ? "revoke_trusted_bypass" : "grant_trusted_bypass")} className={agent.trustedBypass ? quietButton : primaryButton}><BadgeCheck className="h-4 w-4" /> {agent.trustedBypass ? "Revoke Bypass" : "Trusted Bypass"}</button>
                ) : null}
                {agent.accountType === "scout_only" ? (
                  <button type="button" disabled={busy === agent.id} onClick={() => void createActivationLink(agent.id)} className={primaryButton}><Copy className="h-4 w-4" /> Copy Activation Link</button>
                ) : null}
                {agent.accountType === "scout_only" ? (
                  <button type="button" disabled={busy === agent.id} onClick={() => void agentAction(agent.id, "reset_password")} className={quietButton}><KeyRound className="h-4 w-4" /> Reset Password Link / Code</button>
                ) : null}
                {agent.verificationStatus !== "suspended" && agent.id !== "ambua-nest-primary-agent" ? (
                  <button type="button" disabled={busy === agent.id} onClick={() => void agentAction(agent.id, "suspend")} className={`${quietButton} text-rose-700`}><Ban className="h-4 w-4" /> Suspend</button>
                ) : null}
                {agent.verificationStatus === "suspended" ? (
                  <button type="button" disabled={busy === agent.id} onClick={() => void agentAction(agent.id, "reset_pending")} className={quietButton}><RotateCcw className="h-4 w-4" /> Back to pending</button>
                ) : null}
              </div>
            </div>
          ))}
          {agents && !agents.agents.length ? <p className={`${card} text-sm text-slate-500`}>No agents registered yet.</p> : null}
        </div>
      ) : null}

      {tab === "listings" ? (
        <div className="space-y-3">
          {(listings?.listings ?? []).map(({ listing, agentName, agencyName, agentPhone, agentStatus, agentAccountType, trustedBypass, phoneHistory }) => (
            <div key={listing.id} className={`${card} flex flex-col gap-3 sm:flex-row`}>
              <div className="h-44 w-full shrink-0 overflow-hidden rounded-xl bg-slate-900 sm:h-36 sm:w-28">
                {listing.videoUrl ? <video src={listing.videoUrl} poster={listing.thumbnailUrl || undefined} controls muted playsInline preload="metadata" className="h-full w-full object-cover" /> : null}
                {!listing.videoUrl && listing.tiktokVideoUrl ? (
                  <a href={listing.tiktokVideoUrl} target="_blank" rel="noopener noreferrer" className="flex h-full w-full flex-col items-center justify-center gap-1 bg-[#fe2c55] text-xs font-extrabold text-white">
                    TikTok video ↗
                    <span className="font-mono text-[10px] font-normal opacity-80">{listing.tiktokVideoId}</span>
                  </a>
                ) : null}
              </div>
              <div className="min-w-0 flex-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-mono text-xs font-bold text-slate-500">{listing.listingCode}</span>
                  <ModerationPill status={listing.moderationStatus} />
                  <AvailabilityPill status={listing.availabilityStatus} />
                  <Pill tone={listing.auditStatus === "clean" ? "good" : listing.auditStatus === "blocked" ? "bad" : "warn"}>Audit: {listing.auditStatus.replace("_", " ")} · risk {listing.riskScore}</Pill>
                  {agentAccountType === "scout_only" ? <Pill tone="neutral">Scout{trustedBypass ? " · trusted" : ""}</Pill> : null}
                  {agentStatus !== "verified" ? <Pill tone="warn">Agent {agentStatus}</Pill> : null}
                </div>
                <h3 className="mt-1 text-sm font-extrabold text-slate-900">{listing.title}</h3>
                <p className="text-xs text-slate-600">{UNIT_TYPE_LABELS[listing.unitType as UnitType] ?? listing.unitType} · {listing.eldoretArea} · KES {listing.monthlyRentKes.toLocaleString("en-KE")}/month · deposit KES {listing.depositKes.toLocaleString("en-KE")}</p>
                <p className="text-xs text-slate-600">Agent: {agencyName || agentName} ({agentName}) · <a className="font-semibold text-forest" href={`tel:+${agentPhone}`}>+{agentPhone}</a></p>
                <p className="text-[11px] text-slate-500">Created {fmt(listing.createdAt)} · last confirmed {fmt(listing.lastConfirmedAt)} · {listing.viewsCount} views</p>
                {listing.description ? <p className="mt-1 line-clamp-2 text-xs text-slate-600">{listing.description}</p> : null}
                {listing.moderationNote ? <p className="text-[11px] italic text-amber-800">{listing.moderationNote}</p> : null}
                {listing.auditFlags.length ? (
                  <div className="mt-2 rounded-lg bg-amber-50 p-2 text-[11px] text-amber-900">
                    <p className="font-bold">Anti-Scam audit flags</p>
                    <ul className="mt-1 space-y-1">{listing.auditFlags.map((flag, index) => <li key={index}>• {typeof flag === "object" && flag && "message" in flag ? String(flag.message) : String(flag)}</li>)}</ul>
                  </div>
                ) : null}
                {Object.keys(listing.oembedMetadata ?? {}).length ? (
                  <p className="mt-2 break-words text-[11px] text-slate-600"><span className="font-bold">oEmbed:</span> @{String(listing.oembedMetadata.author_unique_id ?? listing.oembedMetadata.authorHandle ?? "unknown")} · {String(listing.oembedMetadata.title ?? listing.oembedMetadata.author_nickname ?? "Video metadata verified")}</p>
                ) : null}
                {phoneHistory.length ? (
                  <div className="mt-2 rounded-lg bg-slate-50 p-2 text-[11px] text-slate-700">
                    <p className="font-bold">Phone-change history</p>
                    {phoneHistory.map((entry) => <p key={entry.id} className="mt-1">{entry.phoneType}: {entry.oldPhone || "—"} → {entry.newPhone} · {entry.changedBy} · {entry.source} · {fmt(entry.changedAt)}</p>)}
                  </div>
                ) : null}
                <div className="mt-2 flex flex-wrap gap-2">
                  {listing.moderationStatus !== "live" && listing.auditStatus !== "blocked" ? <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "approve")} className={primaryButton}><CheckCircle2 className="h-4 w-4" /> Approve &amp; go live</button> : null}
                  <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "re_audit")} className={quietButton}><RotateCcw className="h-4 w-4" /> Re-run audit</button>
                  {listing.moderationStatus !== "rejected" ? <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "reject")} className={`${quietButton} text-rose-700`}>Reject</button> : null}
                  {listing.availabilityStatus !== "taken" ? <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "mark_taken")} className={quietButton}>Mark taken</button> : <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "mark_available")} className={quietButton}>Mark available</button>}
                  <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "confirm")} className={quietButton}>Confirm today</button>
                  {listing.moderationStatus !== "archived" ? <button type="button" disabled={busy === listing.id} onClick={() => void listingAction(listing.id, "archive")} className={quietButton}>Archive</button> : null}
                </div>
              </div>
            </div>
          ))}
          {listings && !listings.listings.length ? <p className={`${card} text-sm text-slate-500`}>No listings submitted yet.</p> : null}
        </div>
      ) : null}

      {tab === "viewings" ? <ViewingBookingsPanel mode="admin" onCountChange={setViewingCount} /> : null}

      {tab === "reviews" ? <ReviewsModeration onChanged={() => void refresh()} /> : null}

      {tab === "blacklist" ? <BlacklistQueue /> : null}

      {tab === "broadcast" ? <BroadcastCampaignsPanel scope="platform" /> : null}

      {tab === "requests" ? (
        <div className="space-y-4">
          <section className="space-y-3">
            <h2 className="text-sm font-extrabold text-slate-900">House requests</h2>
            {(requests?.requests ?? []).map((request) => (
              <div key={request.id} className={`${card} flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between`}>
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <Pill tone={request.status === "open" ? "warn" : request.status === "matched" ? "good" : "neutral"}>{request.status}</Pill>
                    <Pill tone="neutral">{request.source}</Pill>
                    {request.listingCode ? <span className="font-mono text-xs font-bold text-slate-600">{request.listingCode}</span> : null}
                  </div>
                  <p className="mt-1 text-sm font-bold text-slate-900">
                    {request.clientName || "Tenant"} · <a className="text-forest" href={`https://wa.me/${request.clientPhone}`} target="_blank" rel="noopener noreferrer">+{request.clientPhone}</a>
                  </p>
                  <p className="text-xs text-slate-600">
                    {request.unitType ? UNIT_TYPE_LABELS[request.unitType as UnitType] ?? request.unitType : "Any unit"} · {(selectedAreaLabels(request.preferredAreas).join(", ") || "anywhere in Eldoret")}
                    {request.maxBudgetKes ? ` · ≤ KES ${request.maxBudgetKes.toLocaleString("en-KE")}` : ""}
                  </p>
                  {request.notes ? <p className="text-xs italic text-slate-500">“{request.notes}”</p> : null}
                  <p className="text-[11px] text-slate-500">{fmt(request.createdAt)}</p>
                </div>
                <div className="flex shrink-0 gap-2">
                  {request.status !== "matched" ? <button type="button" disabled={busy === request.id} onClick={() => void requestAction(request.id, "matched")} className={quietButton}>Matched</button> : null}
                  {request.status !== "closed" ? <button type="button" disabled={busy === request.id} onClick={() => void requestAction(request.id, "closed")} className={quietButton}>Close</button> : null}
                  {request.status !== "open" ? <button type="button" disabled={busy === request.id} onClick={() => void requestAction(request.id, "open")} className={quietButton}>Reopen</button> : null}
                </div>
              </div>
            ))}
            {requests && !requests.requests.length ? <p className={`${card} text-sm text-slate-500`}>No house requests yet.</p> : null}
          </section>

          <section className="space-y-2">
            <h2 className="flex items-center gap-2 text-sm font-extrabold text-slate-900"><MessageSquareText className="h-4 w-4" /> WhatsApp auto-matcher log (last 50)</h2>
            <div className={`${card} overflow-x-auto p-0`}>
              <table className="w-full text-left text-xs">
                <thead className="bg-group text-[11px] uppercase text-slate-500">
                  <tr><th className="p-2">When</th><th className="p-2">From</th><th className="p-2">Message</th><th className="p-2">Parsed</th><th className="p-2">Matches</th><th className="p-2">Reply</th></tr>
                </thead>
                <tbody>
                  {(requests?.inbound ?? []).map((row) => {
                    const intent = (row.parsedIntent ?? {}) as { unitType?: string; areas?: string[]; maxBudgetKes?: number; kind?: string };
                    return (
                      <tr key={row.messageId} className="border-t border-hairline align-top">
                        <td className="whitespace-nowrap p-2 text-slate-500">{fmt(row.receivedAt)}</td>
                        <td className="p-2 font-mono">+{row.fromPhone}</td>
                        <td className="max-w-[16rem] p-2 text-slate-700">{row.rawText}</td>
                        <td className="p-2 text-slate-600">{[intent.unitType, intent.areas?.join("/"), intent.maxBudgetKes ? `≤${intent.maxBudgetKes}` : "", intent.kind].filter(Boolean).join(" · ") || "—"}</td>
                        <td className="p-2">{(row.matchedListingIds ?? []).length}</td>
                        <td className="p-2"><Pill tone={row.replyStatus === "sent" ? "good" : row.replyStatus === "failed" ? "bad" : "neutral"}>{row.replyStatus}</Pill>{row.replyError ? <p className="mt-1 text-[10px] text-rose-700">{row.replyError}</p> : null}</td>
                      </tr>
                    );
                  })}
                  {requests && !requests.inbound.length ? <tr><td colSpan={6} className="p-3 text-slate-500">No WhatsApp messages received yet.</td></tr> : null}
                </tbody>
              </table>
            </div>
          </section>
        </div>
      ) : null}
    </div>
  );
}

function Stat({ label, value, tone }: { label: string; value: number; tone: "good" | "warn" | "bad" }) {
  const color = tone === "good" ? "text-emerald-700" : tone === "warn" ? "text-amber-700" : "text-rose-700";
  return (
    <div className="rounded-xl bg-group p-2.5">
      <p className={`num text-xl font-extrabold ${color}`}>{value}</p>
      <p className="text-[11px] font-semibold text-slate-500">{label}</p>
    </div>
  );
}
