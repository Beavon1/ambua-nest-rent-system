import { NextRequest } from "next/server";
import { z } from "zod";
import { withDatabaseReady } from "@/db/bootstrap";
import { db } from "@/db";
import { clientBlacklist } from "@/db/schema";
import { writeAuditLog } from "@/lib/audit";
import { requireRoles, resolveActorContext } from "@/lib/rbac";
import { resolveScoutAgentForActor } from "@/lib/marketplace/scout-server";
import { isUniqueViolation, newId } from "@/lib/marketplace/server";
import { validateBlacklistFlag, BLACKLIST_REASON_LABELS, type BlacklistReason } from "@/lib/marketplace/trust";
import { normalizeKenyanPhone } from "@/lib/phone";
import { sanitizeMultilineText, sanitizePlainLine } from "@/lib/sanitize";
import {
  clientCheckForPhone,
  pendingFlagFor,
  phoneHashFor,
  scoutFlagsToday,
} from "@/lib/marketplace/trust-server";

export const dynamic = "force-dynamic";

/** Flags one scout may file per rolling 24 hours. */
const DAILY_FLAG_CAP = 20;

const schema = z.object({
  clientPhone: z.string().trim().min(9, "Enter the client's phone number.").max(20),
  reason: z.string().trim().max(40).optional().default(""),
  notes: z.string().max(1000).optional().default(""),
  incidentRef: z.string().max(80).optional().default(""),
});

/**
 * POST /api/scout/blacklist — a verified scout files a PENDING_REVIEW flag.
 * A flag is a warning only (amber banner) until an admin promotes it to ACTIVE.
 * It needs a reason plus an incident note or reference. The scout is told only
 * that the flag was received, never the status of other scouts' flags.
 */
export async function POST(request: NextRequest) {
  return withDatabaseReady(async () => {
    const body = await request.json().catch(() => null);
    const actor = await resolveActorContext(request, body);
    const denied = requireRoles(actor, ["scout_only"], "flag a client");
    if (denied) return denied;
    const scout = await resolveScoutAgentForActor(actor);
    if (!scout) {
      return Response.json({ error: "Register your scout profile first.", code: "NO_AGENT_PROFILE" }, { status: 403 });
    }
    if (scout.verificationStatus !== "verified") {
      return Response.json(
        { error: "Client flags are available once Ambua Nest Realty has verified your profile.", code: "SCOUT_NOT_VERIFIED" },
        { status: 403 }
      );
    }

    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return Response.json({ error: parsed.error.issues[0]?.message ?? "Invalid flag", code: "VALIDATION" }, { status: 422 });
    }
    const check = validateBlacklistFlag({
      reason: parsed.data.reason,
      notes: parsed.data.notes,
      incidentRef: parsed.data.incidentRef,
    });
    if (!check.ok) {
      return Response.json({ error: check.error, code: "FLAG_INCOMPLETE", field: check.field }, { status: 422 });
    }

    const canonical = normalizeKenyanPhone(parsed.data.clientPhone);
    const phoneHash = phoneHashFor(parsed.data.clientPhone);
    if (!canonical || !phoneHash) {
      return Response.json({ error: "Enter a valid Kenyan phone number (07XX XXX XXX).", code: "PHONE_INVALID", field: "clientPhone" }, { status: 422 });
    }

    const now = new Date();
    if ((await scoutFlagsToday(scout.id, now)) >= DAILY_FLAG_CAP) {
      return Response.json(
        { error: `You have reached ${DAILY_FLAG_CAP} client flags today. Try again tomorrow.`, code: "FLAG_DAILY_CAP" },
        { status: 429, headers: { "Retry-After": "3600" } }
      );
    }
    const existing = await pendingFlagFor(phoneHash, scout.id);
    if (existing) {
      return Response.json(
        { error: "You already have an open flag for this client.", code: "DUPLICATE_PENDING_FLAG", flagId: existing.id },
        { status: 409 }
      );
    }

    let row;
    try {
      [row] = await db
        .insert(clientBlacklist)
        .values({
          id: newId("bl"),
          phoneNormalized: canonical,
          phoneHash,
          reason: check.value.reason,
          notes: sanitizeMultilineText(check.value.notes, 1000),
          incidentRef: sanitizePlainLine(check.value.incidentRef, 80),
          reportedByScoutId: scout.id,
          status: "PENDING_REVIEW",
        })
        .returning();
    } catch (error) {
      if (isUniqueViolation(error)) {
        return Response.json({ error: "You already have an open flag for this client.", code: "DUPLICATE_PENDING_FLAG" }, { status: 409 });
      }
      throw error;
    }

    await writeAuditLog({
      agencyId: actor.agencyId,
      actor,
      action: "marketplace.client_flag.submit",
      entityType: "client_blacklist",
      entityId: row.id,
      summary: `${scout.fullName} flagged a client (${BLACKLIST_REASON_LABELS[check.value.reason as BlacklistReason]}) for review`,
      after: { status: row.status, reason: row.reason, incidentRef: row.incidentRef },
      ip: request.headers.get("x-forwarded-for") ?? "",
      userAgent: request.headers.get("user-agent") ?? "",
    });

    const current = await clientCheckForPhone(parsed.data.clientPhone);
    return Response.json(
      {
        flag: { id: row.id, status: row.status, reason: row.reason, createdAt: row.createdAt },
        message: "Flag received. An admin will review it. Until then it shows as a warning, not a block.",
        clientCheck: { level: current.level, message: current.message },
      },
      { status: 201 }
    );
  });
}
