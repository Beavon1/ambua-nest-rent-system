import crypto from "crypto";
import { db } from "@/db";
import { authEvents } from "@/db/schema";
import { sha256 } from "./session";

export type AuthEventName =
  | "login_success"
  | "login_failed"
  | "logout"
  | "code_minted"
  | "code_revoked"
  | "workspace_switched"
  | "session_denied"
  | "passkey_registered"
  | "passkey_removed"
  | "passkey_login_success"
  | "passkey_login_failed";

export interface AuthEventInput {
  agencyId?: string;
  role?: string;
  event: AuthEventName;
  actorName?: string;
  scopeLabel?: string;
  outcome?: "success" | "failure" | "denied";
  detail?: string;
  ip?: string;
  userAgent?: string;
}

/**
 * Security audit trail. Failures are swallowed on purpose: logging must never
 * break a login or lock a user out.
 */
export async function recordAuthEvent(input: AuthEventInput): Promise<void> {
  try {
    await db.insert(authEvents).values({
      id: `aev-${crypto.randomUUID().slice(0, 16)}`,
      agencyId: (input.agencyId ?? "").slice(0, 120),
      role: (input.role ?? "").slice(0, 40),
      event: input.event,
      actorName: (input.actorName ?? "").slice(0, 160),
      scopeLabel: (input.scopeLabel ?? "").slice(0, 200),
      outcome: input.outcome ?? "success",
      detail: (input.detail ?? "").slice(0, 400),
      ipHash: input.ip ? sha256(input.ip) : "",
      userAgent: (input.userAgent ?? "").slice(0, 400),
      createdAt: new Date(),
    });
  } catch (error) {
    console.error(
      "[auth-audit] Failed to record auth event:",
      error instanceof Error ? error.message : error
    );
  }
}
