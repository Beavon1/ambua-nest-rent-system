import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { withDatabaseReady } from "@/db/bootstrap";
import { getCurrentPeriod } from "@/lib/format";
import {
  OTP_COOKIE_NAME,
  OTP_CODE_LENGTH,
  OTP_SESSION_TTL_MS,
  isOtpConfigured,
  requestOtpChallenge,
  verifyOtpChallenge,
} from "@/lib/assistant/otp";
import {
  normalizeKenyanPhone,
  resolveAssistantIdentity,
  resolveIdentityByPhone,
} from "@/lib/assistant/identity";
import {
  assistantBrandingForIdentity,
  resolveAssistantBrandingForRequest,
} from "@/lib/assistant/branding-server";
import { deskContactPhrase } from "@/lib/assistant/branding";
import { platformBranding } from "@/lib/assistant/branding";
import { runAssistantTurn } from "@/lib/assistant/engine";
import { getLiveAvailableUnits } from "@/lib/assistant/listings";
import {
  isPublicFeedPath,
  sanitizePublicListingContext,
  type PublicListingContext,
} from "@/lib/assistant/public-context";

export const dynamic = "force-dynamic";

/**
 * POST /api/assistant — the floating "Chat with us" widget.
 *
 * Multi-tenant: the desk answers as the workspace the caller belongs to. The
 * agency comes from a server-resolved credential (dashboard session, portal
 * token, verified OTP session) and never from the request body, so another
 * agency's staff can only ever hear their own agency's name, contacts and
 * payment instructions. An unverified visitor on the public site gets Ambua
 * Nest Realty branding.
 *
 * Three modes, distinguished by `action`:
 *
 *   * `chat` (default) — conversational turn. Financial tools are offered only
 *     when the caller already carries a proven credential (dashboard session,
 *     a landlord/tenant portal token, or a verified OTP session cookie).
 *   * `otp_request` — visitor typed their phone number. We resolve the role
 *     that number owns server-side and text a 4-digit code to it. The response
 *     is identical whether or not the number is registered, so it cannot be
 *     used to enumerate accounts.
 *   * `otp_verify` — returns the code. On success we mint a session token and
 *     set it as an httpOnly cookie; only then do financial tools unlock.
 *
 * Nothing here trusts the request body for identity: `phone` is an assertion
 * used to *choose whom to challenge*, never a grant.
 */

const MAX_MESSAGES = 12;

/**
 * Wording that means "this person wants their own financial records".
 * Deliberately broad (English + Swahili/Sheng input is recognised even though
 * the desk always answers in English) because false positives only show a
 * dismissible card, while a false negative looks like the desk ignoring the
 * question.
 */
const FINANCIAL_INTENT =
  /\b(invoice|receipt|balance|arrears|statement|report|payout|commission|rent due|paid|payment|mpesa|m-pesa|risiti|ankara|deni|salio|malipo|kodi|invoice yangu|report yangu|plot yangu|hisabati)\b/i;

interface ChatMessage {
  role: "user" | "assistant";
  content: string;
}

function readMessages(raw: unknown): ChatMessage[] {
  if (!Array.isArray(raw)) return [];
  return raw
    .filter(
      (m): m is { role: string; content: string } =>
        Boolean(m) &&
        typeof m === "object" &&
        typeof (m as { content?: unknown }).content === "string" &&
        ((m as { role?: unknown }).role === "user" ||
          (m as { role?: unknown }).role === "assistant")
    )
    .slice(-MAX_MESSAGES)
    .map((m) => ({
      role: m.role === "assistant" ? ("assistant" as const) : ("user" as const),
      content: m.content.slice(0, 2000),
    }));
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const action =
      typeof body.action === "string" ? body.action : "chat";
    const pathname =
      typeof body.pathname === "string" ? body.pathname.slice(0, 300) : "/";
    /**
     * Public `/houses` feed: house-hunter tools only, regardless of any
     * portal/OTP/dashboard credential the browser happens to carry.
     */
    const publicFeed =
      body.surface === "public_feed" || isPublicFeedPath(pathname);

    if (publicFeed && action !== "chat") {
      return NextResponse.json(
        { error: "Phone verification is not available on the public listings chat." },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const cookieStore = await cookies();
    const otpCookie = cookieStore.get(OTP_COOKIE_NAME)?.value ?? "";
    const portalToken =
      typeof body.portalToken === "string" ? body.portalToken : "";
    /**
     * The httpOnly cookie is the primary credential (the browser sends it
     * automatically). The `otpSession` body field is the widget's
     * sessionStorage copy, used when the cookie is missing — e.g. after the
     * cookie expired but the tab still holds the token. The cookie wins.
     */
    const bodyOtpSession =
      typeof body.otpSession === "string" ? body.otpSession : "";
    const otpSessionToken = otpCookie || bodyOtpSession;

    // ---- OTP: request ----------------------------------------------------
    if (action === "otp_request") {
      const phone = normalizeKenyanPhone(
        typeof body.phone === "string" ? body.phone : ""
      );

      // Always the same outward shape, so probing a number tells the caller
      // nothing about whether it is registered.
      const generic = {
        ok: true,
        otpSent: true,
        message:
          "Thank you. If that number is registered with us, a 4-digit code is on its way on WhatsApp. It expires in 10 minutes.",
      };

      if (!phone || !isOtpConfigured()) {
        return NextResponse.json(
          { ...generic, otpSent: false, otpAvailable: isOtpConfigured() },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      const identity = await withDatabaseReady(() =>
        resolveIdentityByPhone(phone)
      );
      // Wording follows the workspace that number belongs to — never another
      // agency's desk number.
      const branding = await withDatabaseReady(() =>
        assistantBrandingForIdentity(identity)
      );
      const result = await withDatabaseReady(() =>
        requestOtpChallenge({ phone, identity, agencyName: branding.agencyName })
      );

      if (!result.delivered || !result.challengeId) {
        // Rate-limited or delivery failed: still avoid confirming existence,
        // and never claim a code is on its way when the Graph API call errored
        // or the message was not enqueued for delivery.
        return NextResponse.json(
          {
            ...generic,
            otpSent: false,
            message:
              result.reason === "rate_limited"
                ? `You have requested a few codes already. Please wait ten minutes, or ${deskContactPhrase(branding)}.`
                : result.reason === "send_failed"
                  ? `Thank you. I was not able to send the code to that number just now. Please try again in a moment, or ${deskContactPhrase(branding)}.`
                  : generic.message,
          },
          { headers: { "Cache-Control": "no-store" } }
        );
      }

      return NextResponse.json(
        { ...generic, challengeId: result.challengeId },
        { headers: { "Cache-Control": "no-store" } }
      );
    }

    // ---- OTP: verify -----------------------------------------------------
    if (action === "otp_verify") {
      const challengeId =
        typeof body.challengeId === "string" ? body.challengeId : "";
      const code =
        typeof body.code === "string" ? body.code.slice(0, OTP_CODE_LENGTH) : "";

      const result = await withDatabaseReady(() =>
        verifyOtpChallenge({ challengeId, code })
      );

      if (!result.ok || !result.sessionToken) {
        const branding = await withDatabaseReady(() =>
          resolveAssistantBrandingForRequest({
            request,
            portalToken,
            otpSessionToken,
          })
        );
        const reasonText: Record<string, string> = {
          expired: "That code has expired. Please ask me for a fresh one.",
          locked: `Too many attempts. Please ask me for a new code, or ${deskContactPhrase(branding)}.`,
          mismatch: `That code is not correct. ${result.attemptsRemaining} attempt${result.attemptsRemaining === 1 ? "" : "s"} left.`,
          already_used: "That code was already used. Please ask me for a new one.",
          not_configured: `Security codes are not switched on yet. Please ${deskContactPhrase(branding)}.`,
        };
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            reason: result.reason ?? "mismatch",
            message:
              reasonText[result.reason ?? "mismatch"] ??
              "That code did not work. Please try again.",
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      const verifiedName = result.identity?.actorName ?? "";
      const response = NextResponse.json(
        {
          ok: true,
          verified: true,
          role: result.identity?.role ?? "guest",
          name: verifiedName,
          /**
           * Also returned so the widget can keep the session in
           * `sessionStorage` and survive a reload. NOTE: this copy is readable
           * by JavaScript and therefore exposed to XSS, unlike the httpOnly
           * cookie set below which is the primary credential. The route accepts
           * either.
           */
          sessionToken: result.sessionToken,
          message: verifiedName
            ? `Verified. Welcome, ${verifiedName} — you can now ask me about your balance, receipts or report.`
            : "Verified. You can now ask me about your balance, receipts or report.",
        },
        { headers: { "Cache-Control": "no-store" } }
      );
      response.cookies.set({
        name: OTP_COOKIE_NAME,
        value: result.sessionToken,
        httpOnly: true,
        sameSite: "lax",
        secure: process.env.NODE_ENV === "production",
        path: "/",
        maxAge: Math.floor(OTP_SESSION_TTL_MS / 1000),
      });
      return response;
    }

    // ---- Chat -------------------------------------------------------------
    const messages = readMessages(body.messages);
    if (messages.length === 0 || messages[messages.length - 1].role !== "user") {
      return NextResponse.json(
        { error: "A user message is required." },
        { status: 400 }
      );
    }

    const listingContext: PublicListingContext | null = publicFeed
      ? sanitizePublicListingContext(body.listingContext)
      : null;

    /**
     * Identity and the public listings feed are independent, so they run
     * together. Both are cheap now: the feed is a cached, indexed PostgreSQL
     * query rather than a loopback HTTP request to this same server.
     *
     * On the public feed we never resolve credentials at all: the desk runs as
     * an unverified house hunter with Ambua Nest branding and only the public
     * listing tools.
     */
    const [identity, liveUnits] = await Promise.all([
      publicFeed
        ? Promise.resolve({
            verified: false as const,
            source: "none" as const,
            agencyId: "",
            role: "guest" as const,
            actorName: "Public House Hunter",
            landlordName: "",
            tenantId: "",
            staffUserId: "",
            staffRole: "",
            phone: "",
            scopeSummary: "Public listings feed — house-hunter tools only",
          })
        : withDatabaseReady(() =>
            resolveAssistantIdentity({
              request,
              portalToken,
              otpSessionToken,
            })
          ),
      getLiveAvailableUnits(),
    ]);

    // Branding is read from the verified workspace only (cached per agency for
    // 60s), so a turn never waits on a second identity lookup.
    const branding = publicFeed
      ? platformBranding()
      : await withDatabaseReady(() => assistantBrandingForIdentity(identity));

    /**
     * One engine call, one model: `runAssistantTurn` resolves the Gemini model
     * itself (`GEMINI_MODEL`, default `gemini-3.5-flash-lite`) and transparently
     * retries a retired model (404 NOT_FOUND) with a supported one, then drops
     * `thinkingConfig` and retries on a 400 INVALID_ARGUMENT. Nothing in this
     * route may pin a model name.
     */
    const turn = await withDatabaseReady(() =>
      runAssistantTurn({
        identity,
        branding,
        messages,
        pathname,
        period: getCurrentPeriod(),
        liveUnits,
        publicFeed,
        listingContext,
      })
    );

    /**
     * Tells the widget to surface the inline "verify your number" card.
     *
     * Fires only when the visitor asked something financial AND we have no
     * credential for them AND OTP delivery is configured — otherwise we would
     * nag people who just want house prices, or offer a code we cannot send.
     * Never on the public feed, where financial tools are out of scope.
     */
    const lastUserMessage = messages[messages.length - 1]?.content ?? "";
    const verificationRequired =
      !publicFeed &&
      !identity.verified &&
      !portalToken &&
      isOtpConfigured() &&
      FINANCIAL_INTENT.test(lastUserMessage);

    return NextResponse.json(
      {
        reply: turn.reply,
        /** Lets the widget offer "verify with a code" when it matters. */
        verified: identity.verified,
        role: identity.role,
        otpAvailable: isOtpConfigured(),
        verificationRequired,
        publicFeed,
        toolCalls: turn.toolCalls.map((t) => t.name),
        /**
         * Branding hints for the widget's header and OTP card. Public fields
         * only — no rates, no rails, no identity fields.
         */
        agencyName: branding.agencyName,
        isPlatform: branding.isPlatform,
        deskPhone: branding.primaryPhone,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[/api/assistant] error:", error);
    return NextResponse.json(
      {
        error:
          "Could not reach the assistant right now. Please try again in a moment.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
