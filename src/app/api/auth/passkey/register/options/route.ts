import { NextRequest } from "next/server";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { webauthnCredentials } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { getServerSession } from "@/lib/session";
import { assertProductionSecurityEnv } from "@/lib/security-env";
import {
  buildRegistrationOptions,
  passkeyActorKey,
  passkeyScopeForRole,
  signPasskeyChallenge,
  webauthnExpectedOrigin,
  webauthnRpId,
  withPasskeyChallengeCookie,
} from "@/lib/webauthn";

export const dynamic = "force-dynamic";

/** POST /api/auth/passkey/register/options — start Add this device (platform authenticator). */
export async function POST(request: NextRequest) {
  const envStatus = assertProductionSecurityEnv();
  if (!envStatus.challengeSecretReady) {
    return Response.json(
      { error: "Passkeys are not configured for this deployment.", code: "WEBAUTHN_NOT_CONFIGURED" },
      { status: 503, headers: { "Cache-Control": "no-store" } }
    );
  }
  return withDatabaseReady(async () => {
    const session = await getServerSession();
    if (!session) {
      return Response.json(
        { error: "Sign in before adding a passkey.", code: "UNAUTHENTICATED" },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }
    const actorKey = passkeyActorKey(session);
    const scope = passkeyScopeForRole(session.role);
    if (!actorKey || !scope) {
      return Response.json(
        { error: "This account cannot register a passkey.", code: "FORBIDDEN" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const existing = await db
      .select()
      .from(webauthnCredentials)
      .where(
        and(
          eq(webauthnCredentials.actorId, actorKey),
          eq(webauthnCredentials.agencyId, session.agencyId)
        )
      );

    const optionsJSON = await buildRegistrationOptions({
      actorKey,
      rpID: webauthnRpId(),
      existing,
    });
    const token = signPasskeyChallenge({
      challenge: optionsJSON.challenge,
      purpose: "register",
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
  });
}
