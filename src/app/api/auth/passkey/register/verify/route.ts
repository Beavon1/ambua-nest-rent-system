import crypto from "crypto";
import { NextRequest } from "next/server";
import { z } from "zod";
import { db } from "@/db";
import { webauthnCredentials } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { getServerSession } from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import {
  checkRegistrationResponse,
  clearPasskeyChallengeCookie,
  PASSKEY_CHALLENGE_COOKIE,
  passkeyActorKey,
  passkeyScopeForRole,
  sanitizePasskeyDeviceName,
  verifyPasskeyChallenge,
  webauthnExpectedOrigin,
  webauthnRpId,
} from "@/lib/webauthn";

export const dynamic = "force-dynamic";

const schema = z.object({
  response: z.record(z.string(), z.unknown()),
  deviceName: z.string().max(120).optional(),
});

const noStore = { "Cache-Control": "no-store" };

/** POST /api/auth/passkey/register/verify — verify attestation and save the public key. */
export async function POST(request: NextRequest) {
  const cookie = request.cookies.get(PASSKEY_CHALLENGE_COOKIE)?.value;
  const fail = (status: number, code: string, error: string) =>
    clearPasskeyChallengeCookie(
      Response.json({ error, code }, { status, headers: noStore })
    );

  return withDatabaseReady(async () => {
    const session = await getServerSession();
    if (!session) return fail(401, "UNAUTHENTICATED", "Sign in before adding a passkey.");
    const actorKey = passkeyActorKey(session);
    const scope = passkeyScopeForRole(session.role);
    if (!actorKey || !scope) return fail(403, "FORBIDDEN", "This account cannot register a passkey.");

    const parsed = schema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) return fail(400, "INVALID_INPUT", "Invalid passkey response.");

    const challenge = verifyPasskeyChallenge(cookie, { purpose: "register", actorKey });
    if (!challenge) return fail(400, "CHALLENGE_INVALID", "Passkey challenge expired. Please try again.");

    let verified;
    try {
      verified = await checkRegistrationResponse({
        response: parsed.data.response as unknown as Parameters<typeof checkRegistrationResponse>[0]["response"],
        challenge,
        origin: webauthnExpectedOrigin(request.nextUrl.origin),
        rpID: webauthnRpId(),
      });
    } catch {
      return fail(400, "VERIFICATION_FAILED", "Fingerprint / Face Scan could not be verified.");
    }
    if (!verified.verified || !verified.registrationInfo?.userVerified) {
      return fail(400, "VERIFICATION_FAILED", "Fingerprint / Face Scan could not be verified.");
    }

    const { credential } = verified.registrationInfo;
    const inner = parsed.data.response.response;
    const rawTransports =
      inner && typeof inner === "object" && !Array.isArray(inner) && "transports" in inner
        ? (inner as { transports?: unknown }).transports
        : undefined;
    const transports = Array.isArray(rawTransports)
      ? rawTransports
          .filter((t): t is string => typeof t === "string" && t.length <= 32)
          .slice(0, 8)
      : [];
    const deviceName = sanitizePasskeyDeviceName(parsed.data.deviceName);
    const id = `wpk-${crypto.randomUUID().slice(0, 16)}`;

    try {
      await db.insert(webauthnCredentials).values({
        id,
        actorId: actorKey,
        agencyId: session.agencyId,
        credentialId: credential.id,
        publicKey: Buffer.from(credential.publicKey).toString("base64url"),
        counter: credential.counter,
        transports,
        deviceName,
        sessionScope: scope,
        createdAt: new Date(),
      });
    } catch {
      return fail(409, "CREDENTIAL_EXISTS", "This device is already registered as a passkey.");
    }

    await recordAuthEvent({
      agencyId: session.agencyId,
      role: session.role,
      event: "passkey_registered",
      actorName: session.actorName,
      outcome: "success",
      detail: "Platform passkey registered",
      ip: request.headers.get("x-forwarded-for")?.split(",")[0]?.trim() || "",
      userAgent: (request.headers.get("user-agent") ?? "").slice(0, 400),
    });

    return clearPasskeyChallengeCookie(
      Response.json(
        { ok: true, credential: { id, deviceName, createdAt: new Date().toISOString() } },
        { status: 201, headers: noStore }
      )
    );
  });
}
