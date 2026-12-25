/** Server-only handler for the TikTok caption preview endpoints.
 *
 * `POST /api/scout/parse-tiktok` and `POST /api/marketplace/parse-tiktok`
 * share this handler (mirroring how `/api/scout/listings` reuses the
 * marketplace create/list handlers): authenticated scout/agent sessions
 * only, no listing is created, and the response is the parsed caption the
 * forms pre-fill from. Publishing is unchanged — the create endpoint still
 * resolves the video, runs the Anti-Scam Audit Gate and enforces
 * `scout_only` isolation and the `viewing_fee_kes` behaviour.
 */
import type { NextRequest } from "next/server";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import {
  resolveTikTokCaptionPreview,
  tikTokCaptionPreviewResponse,
  TikTokCaptionPreviewError,
} from "./caption-preview";
import { resolveMarketplaceActor } from "./server";

function textField(body: Record<string, unknown>, key: string, maxLength: number): string {
  const value = body[key];
  return typeof value === "string" ? value.slice(0, maxLength) : "";
}

export async function handleParseTikTok(request: NextRequest): Promise<Response> {
  return withDatabaseReady(async () => {
    const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
    const actor = await resolveActorContext(request, body);
    // Previewing a caption needs the same signed-in scout/agent scope as
    // publishing; anonymous callers never reach TikTok resolution.
    const denied = requireRoles(actor, ["admin", "scout_only"], "preview a TikTok caption");
    if (denied) return denied;

    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent) {
      return Response.json({ error: "Register your agent profile first.", code: "NO_AGENT_PROFILE" }, { status: 403 });
    }
    if (actor.role === "scout_only" && resolved.agent.accountType !== "scout_only") {
      return Response.json({ error: "This session is not bound to a scout_only profile.", code: "SCOUT_PROFILE_REQUIRED" }, { status: 403 });
    }
    if (resolved.agent.verificationStatus === "suspended") {
      return Response.json({ error: "This agent profile is suspended.", code: "AGENT_SUSPENDED" }, { status: 403 });
    }

    const payload = body && typeof body === "object" && !Array.isArray(body) ? body : {};
    const tiktokUrl = textField(payload, "tiktokUrl", 600) || textField(payload, "url", 600) || textField(payload, "text", 4000);
    const sharedText = textField(payload, "text", 4000);
    const sharedTitle = textField(payload, "title", 500);
    if (!tiktokUrl.trim()) {
      return Response.json(
        { error: "Paste a TikTok video link first, then auto-fill from its caption.", code: "TIKTOK_URL_REQUIRED" },
        { status: 400 }
      );
    }

    try {
      const preview = await resolveTikTokCaptionPreview({
        tiktokUrl,
        text: sharedText,
        title: sharedTitle,
      });
      return Response.json(tikTokCaptionPreviewResponse(preview), {
        headers: { "Cache-Control": "no-store" },
      });
    } catch (error) {
      if (error instanceof TikTokCaptionPreviewError) {
        return Response.json({ error: error.message, code: error.code }, { status: error.status });
      }
      return Response.json(
        { error: "Could not read that TikTok caption just now. Try again in a moment, or fill the listing in manually.", code: "TIKTOK_OEMBED_FAILED" },
        { status: 502 }
      );
    }
  });
}
