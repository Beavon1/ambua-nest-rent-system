import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import { validateVideoDurationSeconds } from "@/lib/marketplace/video-first";
import { buildObjectKey, getR2Config, presignR2Upload, validateUpload, MAX_UPLOAD_BYTES, ALLOWED_UPLOAD_TYPES } from "@/lib/marketplace/r2";
import { resolveMarketplaceActor } from "@/lib/marketplace/server";

export const dynamic = "force-dynamic";

const schema = z.object({
  kind: z.enum(["video", "image"]),
  contentType: z.string().trim().min(3).max(80),
  sizeBytes: z.coerce.number().int().positive(),
  /** Declared walkthrough duration (seconds); capped at 300 when provided. */
  durationSeconds: z.coerce.number().optional(),
  fileName: z.string().trim().max(200).optional().default(""),
});

/** GET — limits the uploader UI should enforce client-side too. */
export async function GET() {
  const config = getR2Config();
  return Response.json({
    configured: config.configured,
    maxBytes: MAX_UPLOAD_BYTES,
    allowedTypes: { video: Object.keys(ALLOWED_UPLOAD_TYPES.video), image: Object.keys(ALLOWED_UPLOAD_TYPES.image) },
  });
}

/**
 * POST /api/marketplace/uploads/presign — browser → R2 direct upload.
 *
 * Only registered, non-suspended agents get a URL. MIME + size are validated
 * before signing and `Content-Type` is part of the signature, so the bucket
 * rejects anything else. The server never touches the bytes.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["admin"], "upload marketplace media");
    if (denied) return denied;

    const resolved = await resolveMarketplaceActor(actor);
    if (!resolved.agent) return Response.json({ error: "Register your agent profile first.", code: "NO_AGENT_PROFILE" }, { status: 403 });
    if (resolved.agent.verificationStatus === "suspended") return Response.json({ error: "This agent profile is suspended." }, { status: 403 });

    const limit = checkRateLimit({ key: "r2-presign", limit: 60, windowMs: 60 * 60_000, identity: resolved.agent.id });
    if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);
    const ipLimit = checkRateLimit({ key: "r2-presign-ip", limit: 120, windowMs: 60 * 60_000, identity: clientIpFromRequest(request) });
    if (!ipLimit.ok) return rateLimitResponse(ipLimit.retryAfterMs);

    const parsed = schema.safeParse(body);
    if (!parsed.success) return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid upload request" }, { status: 400 });

    if (parsed.data.durationSeconds !== undefined && parsed.data.kind === "video") {
      const duration = validateVideoDurationSeconds(parsed.data.durationSeconds);
      if (!duration.ok) {
        return Response.json({ error: duration.error, code: "VIDEO_DURATION_INVALID" }, { status: 400 });
      }
    }

    const validation = validateUpload(parsed.data);
    if (!validation.ok || !validation.kind || !validation.extension) {
      return Response.json({ error: validation.error ?? "Upload rejected" }, { status: 400 });
    }

    const config = getR2Config();
    if (!config.configured) {
      return Response.json(
        { error: "Media storage is not configured yet. Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY, R2_BUCKET_NAME and R2_PUBLIC_URL.", code: "STORAGE_NOT_CONFIGURED" },
        { status: 503 }
      );
    }

    const key = buildObjectKey(resolved.agent.id, validation.kind, validation.extension);
    const presigned = presignR2Upload(config, key, parsed.data.contentType.toLowerCase().split(";")[0], validation.kind);
    return Response.json(presigned);
  });
}
