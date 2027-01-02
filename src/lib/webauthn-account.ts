/**
 * Live account / suspension revalidation for WebAuthn passkey sign-in.
 *
 * A stored credential proves possession of the device, NOT that the account is
 * still active. Every passkey assertion therefore re-reads the agency user,
 * agency subscription or scout row from PostgreSQL before minting
 * `ambua_session` / `ambua_refresh`. Suspended, deleted, revoked or scope-
 * changed accounts fail closed here — password, access-code and WhatsApp OTP
 * paths remain independent and unchanged.
 */
import { and, eq } from "drizzle-orm";
import { db } from "@/db";
import { agencies, agencyUsers, marketplaceAgents } from "@/db/schema";
import { normalizeStaffRole } from "./staff";
import {
  createSession,
  type SessionScope,
} from "./session";
import {
  evaluateSubscription,
  loadAgencySubscription,
  type SubscriptionState,
} from "./tenant-guard";
import { scoutLoginOtpBypassEnabled } from "./marketplace/scout-auth";

export interface PasskeyLoginContext {
  sessionScope: "admin" | "scout_only";
  actorKey: string;
  agencyId: string;
}

export type PasskeyAccountResult =
  | {
      ok: true;
      scope: SessionScope;
      actorName: string;
      auditDetail: string;
      create: (meta?: { ip?: string; userAgent?: string }) => ReturnType<typeof createSession>;
    }
  | { ok: false; code: string; message: string };

/**
 * Revalidates the live actor and workspace behind a verified passkey.
 * `actorKey` / `agencyId` / `sessionScope` come from the DB credential row,
 * never from the browser response.
 */
export async function resolvePasskeyAccount(
  context: PasskeyLoginContext
): Promise<PasskeyAccountResult> {
  const { actorKey, agencyId, sessionScope } = context;
  if (!actorKey || !agencyId) {
    return { ok: false, code: "CREDENTIAL_INVALID", message: "This passkey is no longer valid." };
  }

  if (sessionScope === "scout_only") {
    if (!actorKey.startsWith("scout:")) {
      return { ok: false, code: "SCOPE_MISMATCH", message: "This passkey cannot sign in here." };
    }
    const [agent] = await db
      .select()
      .from(marketplaceAgents)
      .where(
        and(
          eq(marketplaceAgents.id, actorKey.slice("scout:".length)),
          eq(marketplaceAgents.agencyId, agencyId)
        )
      )
      .limit(1);
    if (!agent || agent.accountType !== "scout_only") {
      return { ok: false, code: "ACCOUNT_NOT_FOUND", message: "This Scout account is no longer available." };
    }
    if (agent.verificationStatus === "suspended") {
      return {
        ok: false,
        code: "SCOUT_SUSPENDED",
        message: "This Scout account is suspended. Contact Ambua Nest Realty.",
      };
    }
    if (
      !agent.phoneVerifiedAt &&
      agent.verificationStatus !== "verified" &&
      !scoutLoginOtpBypassEnabled() &&
      !agent.trustedBypass
    ) {
      return {
        ok: false,
        code: "ACTIVATION_REQUIRED",
        message: "This Scout account is awaiting its activation link from Ambua Nest Realty.",
      };
    }
    const scope: SessionScope = {
      role: "scout_only",
      agencyId: agent.agencyId,
      userId: agent.id,
      actorName: agent.fullName,
    };
    return {
      ok: true,
      scope,
      actorName: agent.fullName,
      auditDetail: "Passkey login (Scout Portal)",
      create: (meta) => createSession(scope, meta),
    };
  }

  if (sessionScope !== "admin") {
    return { ok: false, code: "SCOPE_UNSUPPORTED", message: "This passkey scope is not supported." };
  }

  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);
  if (!agency) {
    return { ok: false, code: "WORKSPACE_MISSING", message: "This workspace no longer exists." };
  }
  const loaded = await loadAgencySubscription(agency.id);
  const evaluation = loaded
    ? loaded.evaluation
    : evaluateSubscription({
        subscriptionStatus: agency.subscriptionStatus as SubscriptionState,
        trialEndsAt: null,
        subscriptionEndsAt: null,
        isPlatformOwner: Boolean(agency.isPlatformOwner),
      });
  if (evaluation.state === "suspended") {
    return {
      ok: false,
      code: "SUBSCRIPTION_SUSPENDED",
      message: "This workspace is suspended. Contact your platform administrator.",
    };
  }

  if (actorKey.startsWith("staff:")) {
    const [user] = await db
      .select()
      .from(agencyUsers)
      .where(
        and(
          eq(agencyUsers.id, actorKey.slice("staff:".length)),
          eq(agencyUsers.agencyId, agencyId)
        )
      )
      .limit(1);
    if (!user) {
      return { ok: false, code: "ACCOUNT_NOT_FOUND", message: "This staff account no longer exists." };
    }
    if (user.status !== "active") {
      return {
        ok: false,
        code: "STAFF_SUSPENDED",
        message: "This staff account has been suspended by the agency owner.",
      };
    }
    const staffRole = normalizeStaffRole(user.role);
    const scope: SessionScope = {
      role: "admin",
      agencyId: agency.id,
      actorName: user.fullName,
      userId: user.id,
      staffRole,
    };
    return {
      ok: true,
      scope,
      actorName: user.fullName,
      auditDetail: `Passkey login (staff: ${staffRole})`,
      create: (meta) => createSession(scope, meta),
    };
  }

  if (actorKey === `agency:${agency.id}`) {
    const scope: SessionScope = {
      role: "admin",
      agencyId: agency.id,
      actorName: agency.ownerName || agency.name,
      staffRole: "agency_owner",
    };
    return {
      ok: true,
      scope,
      actorName: scope.actorName || "Agency owner",
      auditDetail: "Passkey login (agency owner)",
      create: (meta) => createSession(scope, meta),
    };
  }

  return { ok: false, code: "CREDENTIAL_INVALID", message: "This passkey is no longer valid." };
}
