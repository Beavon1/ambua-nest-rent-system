import { NextRequest } from "next/server";
import { z } from "zod";
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { webauthnCredentials } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { getServerSession } from "@/lib/session";
import { recordAuthEvent } from "@/lib/auth-audit";
import { clientIpFromRequest } from "@/lib/rate-limit";
import { passkeyActorKey } from "@/lib/webauthn";

export const dynamic = "force-dynamic";

const noStore = { "Cache-Control": "no-store" };
const deleteSchema = z.object({ id: z.string().trim().min(1).max(80) });

/** GET /api/auth/passkey/credentials — list this actor's registered devices. */
export async function GET() {
  return withDatabaseReady(async () => {
    const session = await getServerSession();
    const actorKey = session ? passkeyActorKey(session) : null;
    if (!session || !actorKey) {
      return Response.json(
        { error: "Sign in to manage passkeys.", code: "UNAUTHENTICATED" },
        { status: 401, headers: noStore }
      );
    }
    const rows = await db
      .select({
        id: webauthnCredentials.id,
        deviceName: webauthnCredentials.deviceName,
        transports: webauthnCredentials.transports,
        sessionScope: webauthnCredentials.sessionScope,
        createdAt: webauthnCredentials.createdAt,
      })
      .from(webauthnCredentials)
      .where(
        and(
          eq(webauthnCredentials.actorId, actorKey),
          eq(webauthnCredentials.agencyId, session.agencyId)
        )
      );
    return Response.json(
      {
        ok: true,
        credentials: rows.map((row) => ({
          id: row.id,
          deviceName: row.deviceName,
          transports: row.transports,
          scope: row.sessionScope,
          createdAt: row.createdAt.toISOString(),
        })),
      },
      { headers: noStore }
    );
  });
}

/** DELETE /api/auth/passkey/credentials — remove one of this actor's devices. */
export async function DELETE(request: NextRequest) {
  return withDatabaseReady(async () => {
    const session = await getServerSession();
    const actorKey = session ? passkeyActorKey(session) : null;
    if (!session || !actorKey) {
      return Response.json(
        { error: "Sign in to manage passkeys.", code: "UNAUTHENTICATED" },
        { status: 401, headers: noStore }
      );
    }
    const parsed = deleteSchema.safeParse(await request.json().catch(() => null));
    if (!parsed.success) {
      return Response.json(
        { error: "Invalid device id.", code: "INVALID_INPUT" },
        { status: 400, headers: noStore }
      );
    }
    const removed = await db
      .delete(webauthnCredentials)
      .where(
        and(
          eq(webauthnCredentials.id, parsed.data.id),
          eq(webauthnCredentials.actorId, actorKey),
          eq(webauthnCredentials.agencyId, session.agencyId)
        )
      )
      .returning({ id: webauthnCredentials.id });
    if (!removed.length) {
      return Response.json(
        { error: "That device is not registered to this account.", code: "NOT_FOUND" },
        { status: 404, headers: noStore }
      );
    }
    await recordAuthEvent({
      agencyId: session.agencyId,
      role: session.role,
      event: "passkey_removed",
      actorName: session.actorName,
      outcome: "success",
      detail: "Passkey device removed",
      ip: clientIpFromRequest(request),
      userAgent: (request.headers.get("user-agent") ?? "").slice(0, 400),
    });
    return Response.json({ ok: true }, { headers: noStore });
  });
}
