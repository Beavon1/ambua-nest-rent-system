import { db } from "@/db";
import { agencies } from "@/db/schema";
import { eq } from "drizzle-orm";
import {
  describeScope,
  getServerSession,
  isSharedCodeSession,
  type ResolvedSession,
} from "./session";
import type { SessionInfo } from "./types";
import { getWorkspacePayload } from "./workspace-server";
import type { WorkspacePayload } from "./types";

export interface PortalContext {
  session: ResolvedSession;
  info: SessionInfo;
}

export { portalPathForRole } from "./session";

/** Resolves the current session for a Server Component. */
export async function loadPortalContext(): Promise<PortalContext | null> {
  // getServerSession applies the same marketplace scope as the API guards,
  // including legacy admin-cookie downgrades, before any workspace payload.
  const session = await getServerSession();
  if (!session) return null;

  const [agency] = await db
    .select({ name: agencies.name, displayName: agencies.displayName })
    .from(agencies)
    .where(eq(agencies.id, session.agencyId))
    .limit(1);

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

  return { session, info };
}

/**
 * Loads the workspace payload for a portal page using the *session* scope only.
 * The role passed here must come from the session, never from the URL.
 */
export async function loadPortalWorkspace(
  session: ResolvedSession
): Promise<WorkspacePayload> {
  return getWorkspacePayload(undefined, session.agencyId, {
    role: session.role,
    landlordName: session.landlordName,
    caretakerName: session.caretakerName,
    tenantId: session.tenantId,
    actorName: session.actorName,
    // Staff identity must survive into the server-rendered payload: without it
    // the first paint treats every staff login as the agency owner (owner-only
    // UI, full roster, unrestricted plots) until the client refetches.
    staffUserId: session.userId,
    staffRole: session.staffRole,
  });
}
