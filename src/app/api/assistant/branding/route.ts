import { NextResponse } from "next/server";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import { OTP_COOKIE_NAME } from "@/lib/assistant/otp";
import { resolveAssistantBrandingForRequest } from "@/lib/assistant/branding-server";
import { resolveIdentityBySession } from "@/lib/assistant/identity";
import { whatsAppHref } from "@/lib/assistant/branding";

export const dynamic = "force-dynamic";

/**
 * GET /api/assistant/branding — what the floating widget is allowed to say.
 *
 * The widget is mounted once in the root layout, so it appears on the public
 * site, on tenant/landlord portals and inside `/dashboard`. It cannot know which
 * agency it is speaking for until the server says so, and the answer must come
 * from a credential:
 *
 *   portal token (the page's own token) → that tenancy/portfolio's agency;
 *   verified OTP session cookie         → the agency the number belongs to;
 *   `/dashboard` session cookie         → the signed-in staff member's agency;
 *   nothing at all                      → Ambua Nest Realty's public desk.
 *
 * Only presentation fields are returned: name, welcome text, English starter
 * chips, monogram and desk number. Never a rate, a payment rail or an identity
 * field, so this endpoint cannot be used to map workspaces or prices.
 */
export async function GET(request: NextRequest) {
  try {
    const url = new URL(request.url);
    const portalToken = (url.searchParams.get("portalToken") ?? "").slice(0, 240);

    const cookieStore = await cookies();
    const otpSessionToken = cookieStore.get(OTP_COOKIE_NAME)?.value ?? "";

    /**
     * No `withDatabaseReady` wrapper on purpose: the resolver owns database
     * readiness, and a portal token must fail closed (500 → widget hidden)
     * rather than degrade to the platform's brand on another agency's page.
     */
    const branding = await resolveAssistantBrandingForRequest({
      request,
      portalToken,
      otpSessionToken,
    });

    /**
     * A signed-in `/dashboard` agency admin (shared access code or staff
     * login) is already authenticated for their agency: the widget hides the
     * "Verify" pill and the chat turn runs as verified. Failure to read the
     * session just means "not signed in" — never an error for the widget.
     */
    let dashboardAdmin = false;
    try {
      const identity = await resolveIdentityBySession(request);
      dashboardAdmin = Boolean(identity?.verified && identity.role === "admin");
    } catch (sessionError) {
      console.error("[GET /api/assistant/branding] session lookup failed", sessionError);
    }

    return NextResponse.json(
      {
        agencyName: branding.agencyName,
        isPlatform: branding.isPlatform,
        headerTitle: branding.headerTitle,
        initials: branding.initials,
        welcome: branding.welcome,
        quickReplies: branding.quickReplies,
        deskPhone: branding.primaryPhone,
        whatsAppUrl: whatsAppHref(branding.primaryPhone),
        dashboardAdmin,
      },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/assistant/branding]", error);
    return NextResponse.json(
      { error: "Could not load the desk details right now." },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
