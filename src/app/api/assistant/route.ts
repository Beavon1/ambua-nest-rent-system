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
import { runAssistantTurn } from "@/lib/assistant/engine";

export const dynamic = "force-dynamic";

/**
 * POST /api/assistant — the public "Chat with Ambua Nest" widget.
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

async function getLiveAvailableUnits(): Promise<string> {
  try {
    const baseUrl =
      process.env.NEXT_PUBLIC_APP_URL || "https://portal.ambuanestrealty.co.ke";
    const res = await fetch(`${baseUrl}/api/public/listings?limit=25`, {
      cache: "no-store",
    });
    if (!res.ok) return "";

    const data = await res.json();
    const rows = Array.isArray(data)
      ? data
      : data.listings || data.houses || data.items || [];
    if (!Array.isArray(rows) || rows.length === 0) return "";

    return rows
      .slice(0, 25)
      .map(
        (u: Record<string, unknown>) =>
          `- ID: ${u.id} | Title: ${u.title || u.name} | Type: ${u.unitType || u.type} | Area: ${u.eldoretArea || u.area || u.location} | Rent: KES ${u.monthlyRentKes ?? u.rent ?? u.price}/mo | Link: /houses/${u.id}`
      )
      .join("\n");
  } catch {
    return "";
  }
}

export async function POST(request: NextRequest) {
  try {
    const body = await request.json().catch(() => ({}));
    const action =
      typeof body.action === "string" ? body.action : "chat";
    const pathname =
      typeof body.pathname === "string" ? body.pathname.slice(0, 300) : "/";

    const cookieStore = await cookies();
    const otpCookie = cookieStore.get(OTP_COOKIE_NAME)?.value ?? "";
    const portalToken =
      typeof body.portalToken === "string" ? body.portalToken : "";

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
          "Sawa. If that number is registered with us, a 4-digit code is on its way on WhatsApp. It expires in 10 minutes.",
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
      const result = await withDatabaseReady(() =>
        requestOtpChallenge({ phone, identity })
      );

      if (!result.delivered || !result.challengeId) {
        // Rate-limited or delivery failed: still avoid confirming existence.
        return NextResponse.json(
          {
            ...generic,
            otpSent: false,
            message:
              result.reason === "rate_limited"
                ? "You have requested a few codes already. Give it ten minutes, or call the desk on 0722712935."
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
        const reasonText: Record<string, string> = {
          expired: "That code has expired. Ask me for a fresh one.",
          locked: "Too many attempts. Ask me for a new code or call 0722712935.",
          mismatch: `That code is not right. ${result.attemptsRemaining} attempt${result.attemptsRemaining === 1 ? "" : "s"} left.`,
          already_used: "That code was already used. Ask me for a new one.",
          not_configured: "Security codes are not switched on yet. Please call 0722712935.",
        };
        return NextResponse.json(
          {
            ok: false,
            verified: false,
            reason: result.reason ?? "mismatch",
            message:
              reasonText[result.reason ?? "mismatch"] ??
              "That code did not work. Try again.",
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }

      const response = NextResponse.json(
        {
          ok: true,
          verified: true,
          role: result.identity?.role ?? "guest",
          name: result.identity?.actorName ?? "",
          message: `Verified. Karibu ${result.identity?.actorName ?? ""} — you can now ask me about your balance, receipts or report.`.trim(),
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

    const identity = await withDatabaseReady(() =>
      resolveAssistantIdentity({
        request,
        portalToken,
        otpSessionToken: otpCookie,
      })
    );

    const liveUnits = await getLiveAvailableUnits();

    const turn = await withDatabaseReady(() =>
      runAssistantTurn({
        identity,
        messages,
        pathname,
        period: getCurrentPeriod(),
        liveUnits,
      })
    );

    return NextResponse.json(
      {
        reply: turn.reply,
        /** Lets the widget offer "verify with a code" when it matters. */
        verified: identity.verified,
        role: identity.role,
        otpAvailable: isOtpConfigured(),
        toolCalls: turn.toolCalls.map((t) => t.name),
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[POST /api/assistant]", error);
    return NextResponse.json(
      {
        error:
          "Could not reach the assistant right now. Please WhatsApp the desk on 0722712935.",
      },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
