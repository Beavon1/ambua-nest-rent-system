import { NextRequest } from "next/server";
import { db } from "@/db";
import { withDatabaseReady } from "@/db/bootstrap";
import { agencies } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  describeScope,
  isSharedCodeSession,
  readSessionTokenFromRequest,
  resolveSessionToken,
  revokeSessionByToken,
  withClearedSessionCookie,
} from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import type { SessionInfo } from "@/lib/types";

export const dynamic = "force-dynamic";

export async function GET(request: NextRequest) {
  try {
    const token = readSessionTokenFromRequest(request);
    const session = await withDatabaseReady(() => resolveSessionToken(token));

    if (!session) {
      return Response.json(
        { authenticated: false },
        { status: 401, headers: { "Cache-Control": "no-store" } }
      );
    }

    const [agency] = await withDatabaseReady(() =>
      db
        .select({ name: agencies.name })
        .from(agencies)
        .where(eq(agencies.id, session.agencyId))
        .limit(1)
    );

    const info: SessionInfo = {
      authenticated: true,
      role: session.role,
      agencyId: session.agencyId,
      agencyName: agency?.name ?? "Workspace",
      actorName: session.actorName,
      landlordName: session.landlordName,
      caretakerName: session.caretakerName,
      tenantId: session.tenantId,
      scopeLabel: describeScope(session),
      expiresAt: session.expiresAt.toISOString(),
      sharedCode: isSharedCodeSession(session),
    };

    return Response.json(
      { authenticated: true, session: info },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[GET /api/auth/session] Error:", error);
    return Response.json(
      { authenticated: false },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}

export async function DELETE(request: NextRequest) {
  try {
    const token = readSessionTokenFromRequest(request);
    const session = await withDatabaseReady(() => resolveSessionToken(token));
    await withDatabaseReady(() => revokeSessionByToken(token));

    if (session) {
      await recordAuthEvent({
        agencyId: session.agencyId,
        role: session.role,
        event: "logout",
        actorName: session.actorName,
        ip: clientIpFromRequest(request),
        userAgent: request.headers.get("user-agent") ?? "",
      });
    }

    return withClearedSessionCookie(
      Response.json(
        { ok: true },
        { headers: { "Cache-Control": "no-store" } }
      )
    );
  } catch (error) {
    console.error("[DELETE /api/auth/session] Error:", error);
    return Response.json(
      { error: "Unable to sign out" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
