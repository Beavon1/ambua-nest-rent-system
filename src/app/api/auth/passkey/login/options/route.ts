import { NextRequest } from "next/server";
import { z } from "zod";
import { assertProductionSecurityEnv } from "@/lib/security-env";
import { checkRateLimit, clientIpFromRequest, rateLimitResponse } from "@/lib/rate-limit";
import {
  buildAuthenticationOptions,
  passkeyLoginChallengeActorKey,
  signPasskeyChallenge,
  webauthnExpectedOrigin,
  webauthnRpId,
  withPasskeyChallengeCookie,
  type PasskeyScope,
} from "@/lib/webauthn";

export const dynamic = "force-dynamic";

const schema = z.object({
  scope: z.enum(["admin", "scout_only"]).optional(),
});

/**
 * POST /api/auth/passkey/login/options — issue a 5-minute single-use challenge.
 *
 * Discoverable (resident) credentials only: the browser prompt lists keys on
 * THIS device, so we never enumerate other users' credential IDs to an
 * unauthenticated caller. The requested scope (when the sign-in surface is
 * role-specific) is bound into the signed challenge cookie and re-checked
 * against the stored credential row at verify time.
 */
export async function POST(request: NextRequest) {
  assertProductionSecurityEnv();
  const limit = checkRateLimit({
    key: "passkey-login-options",
    identity: clientIpFromRequest(request),
    limit: 30,
    windowMs: 5 * 60 * 1000,
  });
  if (!limit.ok) return rateLimitResponse(limit.retryAfterMs);

  const parsed = schema.safeParse(await request.json().catch(() => ({})));
  const scope: PasskeyScope | undefined = parsed.success ? parsed.data.scope : undefined;
  const actorKey = passkeyLoginChallengeActorKey(scope);

  const optionsJSON = await buildAuthenticationOptions({
    rpID: webauthnRpId(),
    credentials: [],
    discoverable: true,
  });
  const token = signPasskeyChallenge({
    challenge: optionsJSON.challenge,
    purpose: "login",
    actorKey,
  });
  if (!token) {
    return Response.json(
      { error: "Passkeys are not configured for this deployment.", code: "WEBAUTHN_NOT_CONFIGURED" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  return withPasskeyChallengeCookie(
    Response.json(
      { optionsJSON, origin: webauthnExpectedOrigin(request.nextUrl.origin) },
      { headers: { "Cache-Control": "no-store" } }
    ),
    token
  );
}
