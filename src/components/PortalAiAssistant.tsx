"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import Link from "next/link";
import { MessageCircle } from "lucide-react";
import {
  DEFAULT_QUICK_REPLIES,
  PLATFORM_AGENCY_NAME,
  PUBLIC_FEED_QUICK_REPLIES,
  WELCOME_PUBLIC,
  WELCOME_PUBLIC_FEED,
} from "@/lib/assistant/branding";
import {
  getActiveListingContext,
  isPublicFeedPath,
  subscribeFeedAssistantContext,
  type PublicListingContext,
} from "@/lib/assistant/public-context";

type ChatMessage = {
  role: "user" | "assistant";
  content: string;
  time: string;
};

/**
 * Presentation-only branding for the widget. Resolved SERVER-SIDE from a
 * credential (portal token, OTP session, dashboard session) via
 * `/api/assistant/branding`; the client can only display it, never choose it.
 */
type DeskBranding = {
  agencyName: string;
  isPlatform: boolean;
  headerTitle: string;
  initials: string;
  welcome: string;
  quickReplies: string[];
  whatsAppUrl: string;
  /** Server-verified signed-in `/dashboard` agency admin. */
  dashboardAdmin?: boolean;
  publicFeed?: boolean;
};

/**
 * What we may show before the server answers.
 *
 * This is Ambua Nest Realty's public desk — correct for every public page. It is
 * deliberately NOT shown on `/portal/*` or `/dashboard`, where the page belongs
 * to a workspace we have not identified yet: on those routes the widget stays
 * hidden until branding resolves, so another agency's portal can never flash our
 * name, number or welcome message.
 */
const PUBLIC_BRANDING: DeskBranding = {
  agencyName: PLATFORM_AGENCY_NAME,
  isPlatform: true,
  headerTitle: "Ambua Nest Desk",
  initials: "AN",
  welcome: WELCOME_PUBLIC,
  quickReplies: [...DEFAULT_QUICK_REPLIES],
  whatsAppUrl: "https://wa.me/254722712935",
};

/** House-hunter branding for the `/houses` feed (no invoice/report copy). */
const PUBLIC_FEED_BRANDING: DeskBranding = {
  ...PUBLIC_BRANDING,
  welcome: WELCOME_PUBLIC_FEED,
  quickReplies: [...PUBLIC_FEED_QUICK_REPLIES],
  publicFeed: true,
};

/** Routes owned by a specific workspace, whose brand must be confirmed first. */
const TENANT_SCOPED_PATH_RE = /^\/(?:portal|dashboard)(?:\/|$)/;

/**
 * Portal visitors are already authenticated by the token in their URL, so the
 * assistant can be handed that same token and skip the OTP step entirely.
 * The path is the only source: a token is never taken from user input.
 */
const PORTAL_TOKEN_RE = /^\/portal\/(?:tenant|landlord)\/([A-Za-z0-9_-]{24,200})/;

/**
 * `sessionStorage` keys for an OTP-verified session.
 *
 * The route also sets an httpOnly cookie, which is the safer primary
 * credential. This copy exists so a reload in the same tab keeps the session
 * when the cookie is unavailable — it is readable by JavaScript, so it must
 * never be treated as equivalent to the cookie.
 */
const OTP_STORAGE_KEY = "ambua.assistant.otp";
const OTP_META_KEY = "ambua.assistant.otpMeta";

/**
 * OTP session held in `sessionStorage`, exposed through `useSyncExternalStore`.
 *
 * Reading storage in a `useEffect` and calling `setState` trips
 * `react-hooks/set-state-in-effect` and causes a cascading render; reading it in
 * a `useState` initialiser instead breaks hydration, because the server has no
 * `sessionStorage`. An external store with a server snapshot is the pattern
 * React actually wants here: the server renders "unverified", the client
 * re-reads once after hydration, no mismatch.
 */
type OtpSnapshot = { token: string; role: string; name: string };

const OTP_SERVER_SNAPSHOT: OtpSnapshot = { token: "", role: "", name: "" };
let otpCache: OtpSnapshot | null = null;
const otpListeners = new Set<() => void>();

function readStoredOtp(): OtpSnapshot {
  if (otpCache) return otpCache;
  let token = "";
  let role = "";
  let name = "";
  try {
    token = window.sessionStorage.getItem(OTP_STORAGE_KEY) ?? "";
    const raw = window.sessionStorage.getItem(OTP_META_KEY);
    if (raw) {
      const meta = JSON.parse(raw) as { role?: string; name?: string };
      role = meta.role ?? "";
      name = meta.name ?? "";
    }
  } catch {
    /* sessionStorage can throw in private modes — stay unverified. */
  }
  otpCache = { token, role, name };
  return otpCache;
}

function subscribeOtp(onChange: () => void): () => void {
  otpListeners.add(onChange);
  return () => {
    otpListeners.delete(onChange);
  };
}

function writeStoredOtp(next: OtpSnapshot): void {
  otpCache = next;
  try {
    if (next.token) {
      window.sessionStorage.setItem(OTP_STORAGE_KEY, next.token);
      window.sessionStorage.setItem(
        OTP_META_KEY,
        JSON.stringify({ role: next.role, name: next.name })
      );
    } else {
      window.sessionStorage.removeItem(OTP_STORAGE_KEY);
      window.sessionStorage.removeItem(OTP_META_KEY);
    }
  } catch {
    /* The httpOnly cookie is the primary credential; this copy is a nicety. */
  }
  for (const listener of otpListeners) listener();
}

function portalTokenFromPath(pathname: string | null): string {
  return PORTAL_TOKEN_RE.exec(pathname ?? "")?.[1] ?? "";
}

function nowTime() {
  return new Date().toLocaleTimeString("en-KE", {
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

// Turns "/houses/123" inside assistant messages into clickable Next.js links
function renderMessageWithLinks(text: string) {
  const parts = text.split(/(\/houses\/[a-zA-Z0-9_-]+)/g);
  return parts.map((part, i) =>
    part.startsWith("/houses/") ? (
      <Link
        key={i}
        href={part}
        className="font-semibold text-emerald-700 underline hover:text-emerald-900"
      >
        View House →
      </Link>
    ) : (
      <span key={i}>{part}</span>
    )
  );
}

type VerifyStep = "idle" | "phone" | "code" | "sending" | "verifying";

export function PortalAiAssistant({ publicFeed = false }: { publicFeed?: boolean }) {
  const pathname = usePathname();
  const [open, setOpen] = useState(false);
  const [input, setInput] = useState("");
  const [loading, setLoading] = useState(false);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  /** Snapshot of the listing card currently in view on the public feed. */
  const activeListing = useSyncExternalStore<PublicListingContext | null>(
    subscribeFeedAssistantContext,
    getActiveListingContext,
    () => null
  );

  /**
   * Branding of the workspace this page belongs to, plus the pathname it was
   * resolved for. `brandingPath === pathname` is the "confirmed" signal.
   */
  const [branding, setBranding] = useState<DeskBranding>(
    publicFeed ? PUBLIC_FEED_BRANDING : PUBLIC_BRANDING
  );
  const [brandingPath, setBrandingPath] = useState("");
  /** While true, the first bubble may still be replaced by the server welcome. */
  const welcomeReplaceable = useRef(true);

  const [messages, setMessages] = useState<ChatMessage[]>([
    {
      role: "assistant",
      content: publicFeed ? WELCOME_PUBLIC_FEED : WELCOME_PUBLIC,
      time: nowTime(),
    },
  ]);

  // ---- Phone / OTP verification state -----------------------------------
  const [verifyStep, setVerifyStep] = useState<VerifyStep>("idle");
  const [phoneInput, setPhoneInput] = useState("");
  const [codeInput, setCodeInput] = useState("");
  const [challengeId, setChallengeId] = useState("");
  const [verifyError, setVerifyError] = useState("");
  const [verifyNotice, setVerifyNotice] = useState("");
  const otp = useSyncExternalStore(
    subscribeOtp,
    readStoredOtp,
    () => OTP_SERVER_SNAPSHOT
  );
  const [otpAvailable, setOtpAvailable] = useState(true);
  /** Signed-in `/dashboard` agency admin: authenticated without an OTP. */
  const [dashboardAdmin, setDashboardAdmin] = useState(false);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages, loading, open, verifyStep]);

  /**
   * Resolves which workspace's desk this page belongs to.
   *
   * The server decides from a credential (portal token in the URL, OTP session
   * cookie, or the `/dashboard` session) — the browser only displays the answer.
   * The first bubble is rewritten with the server's welcome while the visitor
   * has not sent anything yet.
   */
  useEffect(() => {
    const controller = new AbortController();
    const token = publicFeed ? "" : portalTokenFromPath(pathname);
    const query = publicFeed
      ? "?surface=public_feed"
      : token
        ? `?portalToken=${encodeURIComponent(token)}`
        : "";

    fetch(`/api/assistant/branding${query}`, {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("branding"))))
      .then((data: Partial<DeskBranding>) => {
        if (controller.signal.aborted) return;
        const fallback = publicFeed ? PUBLIC_FEED_BRANDING : PUBLIC_BRANDING;
        const next: DeskBranding = {
          agencyName: data.agencyName?.trim() || fallback.agencyName,
          isPlatform: data.isPlatform ?? fallback.isPlatform,
          headerTitle: data.headerTitle?.trim() || fallback.headerTitle,
          initials: data.initials?.trim() || fallback.initials,
          welcome: data.welcome?.trim() || fallback.welcome,
          quickReplies:
            Array.isArray(data.quickReplies) && data.quickReplies.length > 0
              ? data.quickReplies.filter((q): q is string => typeof q === "string")
              : fallback.quickReplies,
          whatsAppUrl: data.whatsAppUrl?.trim() || "",
          publicFeed,
        };
        setDashboardAdmin(Boolean(data.dashboardAdmin));
        setBranding(next);
        setBrandingPath(pathname ?? "");
        if (welcomeReplaceable.current) {
          setMessages((prev) =>
            prev.length === 1 && prev[0].role === "assistant"
              ? [{ ...prev[0], content: next.welcome }]
              : prev
          );
        }
      })
      .catch(() => {
        /* Offline or blocked: keep the public branding on public pages. On a
           workspace route the widget stays hidden (see `brandingReady`). */
      });

    return () => controller.abort();
  }, [pathname, publicFeed]);

  // While the public-feed chat drawer is open, hide the feed's centre video
  // play/pause control so the two overlays never fight for the same space.
  useEffect(() => {
    if (!publicFeed) return;
    if (open) document.documentElement.dataset.anrDeskOpen = "true";
    else delete document.documentElement.dataset.anrDeskOpen;
    return () => {
      delete document.documentElement.dataset.anrDeskOpen;
    };
  }, [publicFeed, open]);

  // Never render the floating widget on printable / signing surfaces:
  // `/print/*` (A4 + 80mm thermal receipts, E-sign, tick sheet) and
  // `/sign/*` (public agreement / document / notice signing). A fixed overlay
  // there would (a) print into the receipt itself and (b) sit on top of the
  // signature pad. The early return is placed after every hook so the hook
  // order stays stable across renders.
  //
  // `!pathname.startsWith("/signup")` — `/signup` is a distinct public,
  // indexable trial-signup route that only shares the `/sign` string prefix
  // (the edge middleware notes the same collision). Without this exclusion the
  // chat button would vanish from the primary conversion page; it should only
  // hide on the signing documents themselves.
  if (
    pathname?.startsWith("/print") ||
    (pathname?.startsWith("/sign") && !pathname.startsWith("/signup"))
  ) {
    return null;
  }

  // The public feed mounts its own house-hunter instance in
  // `src/app/houses/layout.tsx`; the root-layout instance stays off there.
  if (publicFeed ? !isPublicFeedPath(pathname) : isPublicFeedPath(pathname)) {
    return null;
  }

  const portalToken = publicFeed ? "" : portalTokenFromPath(pathname);
  const isVerified = !publicFeed && (Boolean(otp.token) || dashboardAdmin);

  /**
   * On a workspace-owned route (`/portal/*`, `/dashboard`) we refuse to render
   * until the server has told us which agency this is — showing Ambua Nest
   * Realty's desk on another agency's portal would be a brand leak.
   */
  const workspaceRoute = TENANT_SCOPED_PATH_RE.test(pathname ?? "");
  const brandingReady = !workspaceRoute || brandingPath === pathname;
  // "Ambua Nest Desk" → "Ambua Nest"; another agency keeps its full name.
  const launcherName = branding.headerTitle.replace(/\s+Desk$/i, "");

  // Placed after every hook, so the hook order stays stable across renders.
  if (!brandingReady) return null;

  function appendAssistant(content: string) {
    setMessages((prev) => [
      ...prev,
      { role: "assistant", content, time: nowTime() },
    ]);
  }

  function clearSession() {
    writeStoredOtp({ token: "", role: "", name: "" });
  }

  async function sendMessage(text: string) {
    const trimmed = text.trim();
    if (!trimmed || loading) return;
    welcomeReplaceable.current = false;

    const nextMessages: ChatMessage[] = [
      ...messages,
      { role: "user", content: trimmed, time: nowTime() },
    ];
    setMessages(nextMessages);
    setInput("");
    setLoading(true);

    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          messages: nextMessages.map(({ role, content }) => ({ role, content })),
          pathname,
          ...(publicFeed
            ? { surface: "public_feed", listingContext: getActiveListingContext() }
            : { portalToken, otpSession: otp.token }),
        }),
      });
      const data = await res.json();

      if (typeof data.otpAvailable === "boolean") setOtpAvailable(data.otpAvailable);

      // A stored token that the server no longer honours (expired/revoked).
      if (data.verified === false && otp.token) {
        clearSession();
        setVerifyStep("idle");
      }

      setMessages([
        ...nextMessages,
        {
          role: "assistant",
          content:
            data.reply ||
            data.error ||
            "Sorry, the connection dropped for a moment. Please try again, or continue with us on WhatsApp.",
          time: nowTime(),
        },
      ]);

      // The desk asked for something financial that needs a proved number.
      // Never on the public listings feed.
      if (!publicFeed && data.verificationRequired && data.otpAvailable) {
        setVerifyNotice(
          "To pull your invoice, receipt or plot report, confirm your number first."
        );
        // Never yank the card out from under an in-flight request.
        setVerifyStep((current) =>
          current === "sending" || current === "verifying" ? current : "phone"
        );
      }
    } catch {
      setMessages([
        ...nextMessages,
        {
          role: "assistant",
          content:
            "The connection hiccuped. Please try again, or continue with us on WhatsApp.",
          time: nowTime(),
        },
      ]);
    } finally {
      setLoading(false);
    }
  }

  async function requestOtp() {
    if (verifyStep === "sending") return;
    const phone = phoneInput.trim();
    if (phone.replace(/\D+/g, "").length < 9) {
      setVerifyError("Please enter your number, for example 0712345678 or 254712345678.");
      return;
    }

    setVerifyError("");
    setVerifyStep("sending");

    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "otp_request", phone, pathname }),
      });
      const data = await res.json();

      if (data.challengeId) {
        setChallengeId(data.challengeId);
        setVerifyNotice(
          data.message ??
            "Code sent on WhatsApp. It expires in 10 minutes."
        );
        setVerifyStep("code");
      } else {
        // Unknown number, rate-limited or delivery failed. The server keeps the
        // wording generic on purpose, so we relay it and stay on this step.
        setVerifyNotice(data.message ?? "");
        setVerifyStep("phone");
        setVerifyError(
          data.otpSent === false
            ? ""
            : "We could not send a code just now. Please try again, or continue on WhatsApp."
        );
      }
    } catch {
      setVerifyError("Network problem sending the code. Try again.");
      setVerifyStep("phone");
    }
  }

  async function submitCode() {
    if (verifyStep === "verifying") return;
    const code = codeInput.replace(/\D+/g, "");
    if (code.length !== 4) {
      setVerifyError("Enter the 4-digit code from WhatsApp.");
      return;
    }

    setVerifyError("");
    setVerifyStep("verifying");

    try {
      const res = await fetch("/api/assistant", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "otp_verify", challengeId, code }),
      });
      const data = await res.json();

      if (!res.ok || !data.verified || !data.sessionToken) {
        setVerifyError(data.message ?? "That code did not work. Try again.");
        setVerifyStep("code");
        return;
      }

      writeStoredOtp({
        token: data.sessionToken,
        role: data.role ?? "",
        name: data.name ?? "",
      });
      setVerifyStep("idle");
      setVerifyNotice("");
      setCodeInput("");

      appendAssistant(
        data.message ??
          "Verified. You can now ask me about your balance, receipts or plot report."
      );
    } catch {
      setVerifyError("Network problem verifying the code. Try again.");
      setVerifyStep("code");
    }
  }

  const roleLabel =
    otp.role === "landlord"
      ? "Landlord"
      : otp.role === "tenant"
        ? "Tenant"
        : otp.role === "admin"
          ? "Agency"
          : "";

  /**
   * Public feed overlays stay in the video area: above the listing card's
   * bottom action bar (measured live by HouseFeed) and below the top header
   * and category chips. The compact circular launcher on the right edge also
   * stays clear of the centred video play/pause control.
   */
  const feedOffsetStyle = publicFeed
    ? {
        bottom:
          "clamp(4.5rem, calc(var(--anr-feed-actions-height, 0px) + 0.75rem + env(safe-area-inset-bottom)), calc(100dvh - 9rem))",
      }
    : undefined;

  const quickReplies =
    publicFeed && activeListing
      ? [
          `Is ${activeListing.listingCode} still available?`,
          ...branding.quickReplies.filter(
            (q) => !q.toLowerCase().includes("invoice") && !q.toLowerCase().includes("plot")
          ),
        ]
      : branding.quickReplies;

  return (
    <div
      className={publicFeed ? "fixed right-2 z-[9999] font-sans" : "fixed bottom-5 right-5 z-[9999] font-sans"}
      style={feedOffsetStyle}
    >
      {open ? (
        <div
          className={
            publicFeed
              ? "flex w-[min(calc(100vw-1rem),380px)] flex-col overflow-hidden rounded-2xl border border-slate-300 bg-[#EFEAE2] shadow-2xl"
              : "flex h-[520px] w-[350px] flex-col overflow-hidden rounded-2xl border border-slate-300 bg-[#EFEAE2] shadow-2xl sm:w-[380px]"
          }
          style={
            publicFeed
              ? {
                  maxHeight:
                    "min(calc(100dvh - var(--anr-feed-actions-height, 0px) - 8.5rem), 28rem)",
                }
              : undefined
          }
        >
          {/* WhatsApp-style top bar */}
          <div className="flex items-center justify-between bg-[#075E54] px-3.5 py-2.5 text-white">
            <div className="flex items-center gap-2.5">
              <div className="relative flex h-9 w-9 items-center justify-center rounded-full bg-[#25D366] text-xs font-bold text-slate-950">
                {branding.initials}
                <span className="absolute bottom-0 right-0 h-2.5 w-2.5 rounded-full border-2 border-[#075E54] bg-[#25D366]" />
              </div>
              <div>
                <p className="text-sm font-semibold leading-tight">
                  {branding.headerTitle}
                </p>
                <p className="text-[11px] text-emerald-100">
                  {loading
                    ? "typing..."
                    : isVerified
                      ? `Verified${roleLabel ? ` · ${roleLabel}` : ""}`
                      : "Online · Replies instantly"}
                </p>
              </div>
            </div>

            <div className="flex items-center gap-1.5">
              {!publicFeed && !isVerified && otpAvailable && verifyStep === "idle" && (
                <button
                  type="button"
                  onClick={() => {
                    setVerifyError("");
                    setVerifyNotice("");
                    setVerifyStep("phone");
                  }}
                  title="Verify your phone to see invoices and plot reports"
                  className="rounded-md bg-[#128C7E] px-2 py-1 text-[10px] font-semibold hover:bg-[#25D366] hover:text-slate-950"
                >
                  Verify
                </button>
              )}
              {branding.whatsAppUrl && (
                <a
                  href={branding.whatsAppUrl}
                  target="_blank"
                  rel="noreferrer"
                  title="Continue on WhatsApp"
                  className="rounded-md bg-[#128C7E] px-2 py-1 text-[11px] font-medium hover:bg-[#25D366] hover:text-slate-950"
                >
                  WhatsApp
                </a>
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="rounded-md px-2 py-1 text-xs font-medium hover:bg-[#128C7E]"
              >
                ✕
              </button>
            </div>
          </div>

          {/* Active listing context from the card currently on screen */}
          {publicFeed && activeListing ? (
            <div className="flex items-center justify-between gap-2 border-b border-emerald-200 bg-emerald-50 px-3 py-1.5 text-[10px] text-[#075E54]">
              <p className="min-w-0 truncate font-semibold">
                <span className="font-mono">{activeListing.listingCode}</span>
                {activeListing.area ? ` · ${activeListing.area}` : ""}
                {activeListing.rentKes !== null
                  ? ` · KES ${activeListing.rentKes.toLocaleString("en-KE")}/mo`
                  : ""}
                {activeListing.viewingFeeKes !== null
                  ? ` · Viewing fee KES ${activeListing.viewingFeeKes.toLocaleString("en-KE")}`
                  : ""}
              </p>
              <span className="shrink-0 rounded-full bg-[#075E54] px-2 py-0.5 font-bold text-white">
                Viewing
              </span>
            </div>
          ) : null}

          {/* Chat messages feed */}
          <div className="flex-1 space-y-2.5 overflow-y-auto px-3 py-3 text-[13px] leading-snug">
            {messages.map((m, idx) => {
              const isUser = m.role === "user";
              return (
                <div
                  key={idx}
                  className={`flex ${isUser ? "justify-end" : "justify-start"}`}
                >
                  <div
                    className={`max-w-[82%] rounded-xl px-3 py-2 shadow-sm whitespace-pre-line ${
                      isUser
                        ? "rounded-tr-none bg-[#D9FDD3] text-slate-900"
                        : "rounded-tl-none bg-white text-slate-900"
                    }`}
                  >
                    <div>
                      {isUser
                        ? m.content
                        : renderMessageWithLinks(m.content)}
                    </div>
                    <div className="mt-1 flex items-center justify-end gap-1 text-[10px] text-slate-500">
                      <span>{m.time}</span>
                      {isUser && (
                        <span className="font-bold text-[#53BDEB]">✓✓</span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}

            {loading && (
              <div className="flex justify-start">
                <div className="rounded-xl rounded-tl-none bg-white px-3.5 py-2 text-xs text-slate-500 shadow-sm">
                  <span className="animate-pulse">● ● ●</span>
                </div>
              </div>
            )}
            <div ref={bottomRef} />
          </div>

          {/* ---- Inline phone / OTP verification card ---- */}
          {!publicFeed && (isVerified || verifyStep !== "idle") && (
            <div className="border-t border-emerald-200 bg-white px-3 py-2.5">
              {isVerified ? (
                <div className="flex items-center justify-between gap-2">
                  <p className="text-[11px] font-medium text-emerald-800">
                    ✅ Verified{otp.name ? ` · ${otp.name}` : ""}
                    {roleLabel ? ` (${roleLabel})` : ""}
                  </p>
                  <button
                    type="button"
                    onClick={() => {
                      clearSession();
                      setVerifyStep("idle");
                    }}
                    className="text-[10px] font-medium text-slate-500 underline hover:text-slate-700"
                  >
                    Sign out
                  </button>
                </div>
              ) : verifyStep === "phone" || verifyStep === "sending" ? (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void requestOtp();
                  }}
                  className="space-y-1.5"
                >
                  <p className="text-[11px] font-semibold text-[#075E54]">
                    Verify phone for invoices &amp; reports
                  </p>
                  <p className="text-[10px] leading-snug text-slate-500">
                    {verifyNotice ||
                      "We will text a 4-digit code to your number on WhatsApp."}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="tel"
                      inputMode="tel"
                      autoComplete="tel"
                      value={phoneInput}
                      onChange={(e) => setPhoneInput(e.target.value)}
                      placeholder="0712345678"
                      aria-label="Phone number"
                      className="min-w-0 flex-1 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-xs text-slate-900 focus:border-[#00A884] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={verifyStep === "sending"}
                      className="shrink-0 rounded-full bg-[#00A884] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#008F6F] disabled:opacity-50"
                    >
                      {verifyStep === "sending" ? "Sending…" : "Send code"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVerifyStep("idle");
                        setVerifyError("");
                        setVerifyNotice("");
                      }}
                      aria-label="Cancel verification"
                      className="shrink-0 rounded-full px-2 py-1.5 text-[11px] text-slate-500 hover:bg-slate-100"
                    >
                      ✕
                    </button>
                  </div>
                  {verifyError && (
                    <p className="text-[10px] font-medium text-red-600">
                      {verifyError}
                    </p>
                  )}
                </form>
              ) : (
                <form
                  onSubmit={(e) => {
                    e.preventDefault();
                    void submitCode();
                  }}
                  className="space-y-1.5"
                >
                  <p className="text-[11px] font-semibold text-[#075E54]">
                    Enter the 4-digit code
                  </p>
                  <p className="text-[10px] leading-snug text-slate-500">
                    {verifyNotice || "Check your WhatsApp messages."}
                  </p>
                  <div className="flex items-center gap-1.5">
                    <input
                      type="text"
                      inputMode="numeric"
                      autoComplete="one-time-code"
                      maxLength={4}
                      value={codeInput}
                      onChange={(e) =>
                        setCodeInput(e.target.value.replace(/\D+/g, "").slice(0, 4))
                      }
                      placeholder="••••"
                      aria-label="4-digit verification code"
                      className="w-24 rounded-full border border-slate-300 bg-white px-3 py-1.5 text-center text-sm font-bold tracking-[0.35em] text-slate-900 focus:border-[#00A884] focus:outline-none"
                    />
                    <button
                      type="submit"
                      disabled={verifyStep === "verifying"}
                      className="shrink-0 rounded-full bg-[#00A884] px-3 py-1.5 text-[11px] font-semibold text-white hover:bg-[#008F6F] disabled:opacity-50"
                    >
                      {verifyStep === "verifying" ? "Checking…" : "Verify"}
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        setVerifyStep("phone");
                        setCodeInput("");
                        setVerifyError("");
                        setVerifyNotice("");
                      }}
                      className="shrink-0 text-[10px] font-medium text-slate-500 underline hover:text-slate-700"
                    >
                      Change number
                    </button>
                  </div>
                  {verifyError && (
                    <p className="text-[10px] font-medium text-red-600">
                      {verifyError}
                    </p>
                  )}
                </form>
              )}
            </div>
          )}

          {/* Quick starter chips */}
          {messages.length <= 2 && verifyStep === "idle" && (
            <div className="flex flex-wrap gap-1.5 bg-[#EFEAE2] px-3 pb-2">
              {quickReplies.map((q) => (
                <button
                  key={q}
                  type="button"
                  onClick={() => sendMessage(q)}
                  className="rounded-full border border-emerald-300 bg-white px-2.5 py-1 text-[11px] font-medium text-[#075E54] shadow-xs hover:bg-emerald-50"
                >
                  {q}
                </button>
              ))}
            </div>
          )}

          {/* WhatsApp-style pill input bar */}
          <form
            onSubmit={(e) => {
              e.preventDefault();
              sendMessage(input);
            }}
            className="flex items-center gap-2 bg-[#F0F2F5] px-2.5 py-2"
          >
            <input
              type="text"
              value={input}
              onChange={(e) => setInput(e.target.value)}
              placeholder="Type a message..."
              className="flex-1 rounded-full bg-white px-4 py-2 text-xs text-slate-900 shadow-xs focus:outline-none"
            />
            <button
              type="submit"
              disabled={loading || !input.trim()}
              className="flex h-9 w-9 items-center justify-center rounded-full bg-[#00A884] text-sm font-bold text-white shadow-xs hover:bg-[#008F6F] disabled:opacity-40"
              aria-label="Send message"
            >
              ➤
            </button>
          </form>
        </div>
      ) : (
        <button
          type="button"
          onClick={() => setOpen(true)}
          aria-label={`Chat with ${branding.headerTitle}`}
          className={
            publicFeed
              ? "flex items-center gap-1.5 rounded-full bg-[#25D366] px-3 py-2.5 text-[11px] font-extrabold text-[#075E54] shadow-lg ring-2 ring-[#075E54]/40 transition hover:scale-105 hover:bg-[#20BD5A]"
              : "flex items-center gap-2.5 rounded-full bg-[#25D366] px-4 py-3 text-xs font-bold text-slate-950 shadow-lg transition hover:scale-105 hover:bg-[#20BD5A]"
          }
        >
          {publicFeed ? (
            <>
              <MessageCircle className="h-5 w-5 shrink-0" aria-hidden="true" />
              <span className="sm:hidden">Desk</span>
              <span className="hidden sm:inline">{branding.headerTitle}</span>
            </>
          ) : (
            <>
              <span className="h-2.5 w-2.5 rounded-full bg-[#075E54]" />
              <span>Chat with {launcherName}</span>
            </>
          )}
        </button>
      )}
    </div>
  );
}
