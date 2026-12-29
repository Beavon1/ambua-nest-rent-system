import { NextRequest } from "next/server";
import { db } from "@/db";
import { agencies } from "@/db/schema";
import { withDatabaseReady } from "@/db/bootstrap";
import { eq } from "drizzle-orm";
import { z } from "zod";
import {
  requireRoles,
  resolveActorContext,
  requireActorScope,
} from "@/lib/rbac";

import { requireWriteAccess } from "@/lib/tenant-guard";
import { forbiddenResponse } from "@/lib/rbac";
import { staffCan } from "@/lib/staff";
import { writeAuditLog } from "@/lib/audit";
import { agencyTerms, commissionLabel, ordinal, settlementLabel } from "@/lib/plot-terms";
import { AGENCY_TERMS_KEYS, agencyTermsShape, windowError } from "@/lib/plot-terms-input";
import { normalizeSocialLinks } from "@/lib/split-rails";
import {
  WORKSPACE_ROUTING_KEYS,
  workspaceRoutingShape,
} from "@/lib/plot-routing-input";
import { workspaceSplitRailsShape } from "@/lib/split-rails-input";
import {
  legacyCollectionMode,
  normalizeRepairSettlementMode,
  normalizeRentCollectionMode,
  repairSettlementModeLabel,
  rentCollectionModeLabel,
} from "@/lib/repair-routing";

export const dynamic = "force-dynamic";

const updateAgencySchema = z.object({
  agencyId: z.string().trim().optional(),
  name: z.string().trim().min(1).max(160).optional(),
  displayName: z.string().trim().max(160).optional(),
  ...agencyTermsShape,
  /** Workspace repair-routing defaults (migration 0032). */
  ...workspaceRoutingShape,
  currency: z.string().trim().min(1).max(10).optional(),
  phone: z.string().trim().max(80).optional(),
  secondaryPhone: z.string().trim().max(80).optional(),
  email: z.string().trim().max(140).optional(),
  address: z.string().trim().max(260).optional(),
  paybillNumber: z.string().trim().max(60).optional(),
  accountPrefix: z.string().trim().max(60).optional(),
  paybillNotes: z.string().trim().max(1000).optional(),
  receiptThankYouNote: z.string().trim().max(1500).optional(),
  logoUrl: z.string().max(4_000_000).optional(),
  logoScale: z.coerce.number().int().min(40).max(200).optional(),
  stampMode: z.enum(["generated", "image"]).optional(),
  stampImageUrl: z.string().max(4_000_000).optional(),
  stampTitle: z.string().trim().max(120).optional(),
  stampSubtitle: z.string().trim().max(120).optional(),
  stampFooter: z.string().trim().max(120).optional(),
  stampColor: z.string().trim().max(30).optional(),
  stampBorderStyle: z
    .enum(["double-circle", "rectangle-double", "badge-oval", "dashed-rect"])
    .optional(),
  stampRotation: z.coerce.number().int().min(-35).max(35).optional(),
  stampOpacity: z.coerce.number().min(0.2).max(1).optional(),
  stampPosition: z
    .enum(["bottom-right", "bottom-left", "top-right", "center-watermark"])
    .optional(),
  stampScale: z.coerce.number().int().min(60).max(160).optional(),
  agentSignatureName: z.string().trim().max(160).optional(),
  agentSignatureTitle: z.string().trim().max(160).optional(),
  agentSignatureUrl: z.string().max(4_000_000).optional(),
  whatsappAutoSend: z.boolean().optional(),
  /** Print `Approved by <reviewer>` on A4 / 80mm receipts. */
  showApprovalStampOnReceipts: z.boolean().optional(),
  planTier: z.enum(["trial", "starter_1000", "pro"]).optional(),
  subscriptionStatus: z.enum(["trialing", "active", "past_due"]).optional(),
  ownerName: z.string().trim().max(120).optional(),
  // ---- Split payment rails (migration 0033) ------------------------------
  ...workspaceSplitRailsShape,
  // ---- Public founder & agency profile (migration 0033) ------------------
  founderName: z.string().trim().max(160).optional(),
  founderTitle: z.string().trim().max(160).optional(),
  founderBio: z.string().trim().max(4000).optional(),
  founderPhotoUrl: z.string().max(4_000_000).optional(),
  cityCounty: z.string().trim().max(200).optional(),
  socialLinks: z
    .array(
      z.object({
        platform: z.string().trim().max(24).optional().default(""),
        label: z.string().trim().max(60).optional().default(""),
        url: z.string().trim().max(300).optional().default(""),
      })
    )
    .max(6)
    .optional(),
  // ---- Kenyan statutory identity, printed on every agency document --------
  businessRegNo: z.string().trim().max(60).optional(),
  kraPin: z.string().trim().max(40).optional(),
  contactEmail: z.string().trim().max(140).optional(),
  registeredAddress: z.string().trim().max(260).optional(),
  accountingYearEnd: z.string().trim().max(20).optional(),
});

function sanitizeAgencyRow<T extends { passwordHash?: unknown } | null>(
  row: T
): Omit<NonNullable<T>, "passwordHash"> | null {
  if (!row) return null;
  const { passwordHash: _omitted, ...safe } = row;
  void _omitted;
  return safe;
}

export async function GET(request: NextRequest) {
  try {
    const actor = await withDatabaseReady(() => resolveActorContext(request));
    const authErr = requireActorScope(actor);
    if (authErr) return authErr;

    const agency = await withDatabaseReady(async () => {
      const [row] = await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, actor.agencyId))
        .limit(1);
      return sanitizeAgencyRow(row ?? null);
    });
    return Response.json({ agency }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("[GET /api/agency] Error:", error);
    return Response.json(
      { error: "Failed to load agency settings" },
      { status: 500 }
    );
  }
}

export async function PATCH(request: NextRequest) {
  try {
    const body = await request.json();
    const actor = await withDatabaseReady(() =>
      resolveActorContext(request, body)
    );

    const denied = requireRoles(
      actor,
      ["admin"],
      "change agency settings, commission defaults, or official stamp configuration"
    );
    if (denied) return denied;

    const writeDenied = await requireWriteAccess(actor);
    if (writeDenied) return writeDenied;

    /**
     * Staff permissions:
     *  - field agents never change agency settings (branding, Paybill, stamp…);
     *  - office managers may save day-to-day settings but not branding, Paybill
     *    or the commission rate — those stay with the CEO.
     */
    if (!staffCan(actor, "edit_branding")) {
      return forbiddenResponse(
        "Forbidden: only the agency owner (CEO) can change agency branding, stamp and document settings."
      );
    }

    const parsed = updateAgencySchema.safeParse(body);
    if (!parsed.success) {
      return Response.json(
        { error: parsed.error.issues[0]?.message ?? "Invalid agency settings" },
        { status: 400 }
      );
    }

    const { agencyId: _ignored, ...restData } = parsed.data;
    void _ignored;

    const termsChange = AGENCY_TERMS_KEYS.some((key) => restData[key] !== undefined);
    const routingChange = WORKSPACE_ROUTING_KEYS.some((key) => restData[key] !== undefined);
    if (termsChange && !staffCan(actor, "edit_commission")) {
      return forbiddenResponse(
        "Forbidden: commission, due dates and settlement defaults can only be changed by the agency owner (CEO)."
      );
    }
    if (routingChange && !staffCan(actor, "edit_commission")) {
      return forbiddenResponse(
        "Forbidden: rent flow, service-provider payment and the auto-approve limit can only be changed by the agency owner (CEO)."
      );
    }
    const badWindow = windowError(
      restData.settlementStartDayDefault,
      restData.settlementEndDayDefault
    );
    if (badWindow) return Response.json({ error: badWindow }, { status: 400 });
    if (!staffCan(actor, "edit_paybill") && restData.paybillNumber !== undefined) {
      return forbiddenResponse(
        "Forbidden: the agency Paybill / Till number can only be changed by the agency owner (CEO)."
      );
    }

    /**
     * Keep the two rent-flow vocabularies in lockstep.
     *
     * `defaultRentCollectionMode` is the new selector; `collectionModeDefault`
     * is what the remittance/commission engine has always read. Whichever one
     * arrives, both are written with the same value (`agency_collected` ⇄
     * `agency_collected_remit`) so maintenance routing and settlement can never
     * disagree.
     */
    const routingPatch: {
      collectionModeDefault?: string;
      defaultRentCollectionMode?: string;
    } = {};
    if (restData.defaultRentCollectionMode !== undefined) {
      const mode = normalizeRentCollectionMode(restData.defaultRentCollectionMode);
      if (mode) {
        routingPatch.defaultRentCollectionMode = mode;
        routingPatch.collectionModeDefault = legacyCollectionMode(mode);
      }
    } else if (restData.collectionModeDefault !== undefined) {
      const mode = normalizeRentCollectionMode(restData.collectionModeDefault);
      if (mode) {
        routingPatch.defaultRentCollectionMode = mode;
        routingPatch.collectionModeDefault = legacyCollectionMode(mode);
      }
    }
    if (restData.defaultRepairSettlementMode !== undefined) {
      const mode = normalizeRepairSettlementMode(restData.defaultRepairSettlementMode);
      if (!mode) {
        return Response.json(
          { error: "Choose a service-provider payment mode.", code: "INVALID_INPUT" },
          { status: 400 }
        );
      }
      restData.defaultRepairSettlementMode = mode;
    }

    // Social links are JSONB: drop blanks, require http(s) URLs, cap the list.
    if (restData.socialLinks !== undefined) {
      restData.socialLinks = normalizeSocialLinks(restData.socialLinks).map((link) => ({
        platform: link.platform,
        label: link.label,
        url: link.url,
      }));
    }

    const updated = await withDatabaseReady(async () => {
      // The platform credit is locked on every plan — never plan-gated.
      const [row] = await db
        .update(agencies)
        .set({ ...restData, ...routingPatch, showPoweredBy: true, updatedAt: new Date() })
        .where(eq(agencies.id, actor.agencyId))
        .returning();
      return row;
    });

    if (!updated) {
      return Response.json({ error: "Agency not found" }, { status: 404 });
    }

    const railsChange =
      restData.rentPaybill !== undefined ||
      restData.rentTill !== undefined ||
      restData.rentAccountName !== undefined ||
      restData.penaltyTill !== undefined ||
      restData.penaltyPaybill !== undefined ||
      restData.penaltyAccountName !== undefined;
    if (railsChange) {
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "agency_split_rails_updated",
        entityType: "agency",
        entityId: actor.agencyId,
        summary: `Split payment rails updated — rent ${updated.rentPaybill || updated.rentTill ? `${updated.rentPaybill || updated.rentTill}${updated.rentAccountName ? ` · ${updated.rentAccountName}` : ""}` : "inherit"}, penalty ${updated.penaltyTill || updated.penaltyPaybill || "platform till"}.`,
        after: {
          rentPaybill: updated.rentPaybill,
          rentTill: updated.rentTill,
          rentAccountName: updated.rentAccountName,
          penaltyTill: updated.penaltyTill,
          penaltyPaybill: updated.penaltyPaybill,
          penaltyAccountName: updated.penaltyAccountName,
        },
      });
    }

    const profileChange =
      restData.founderName !== undefined ||
      restData.founderTitle !== undefined ||
      restData.founderBio !== undefined ||
      restData.founderPhotoUrl !== undefined ||
      restData.cityCounty !== undefined ||
      restData.socialLinks !== undefined;
    if (profileChange) {
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "agency_founder_profile_updated",
        entityType: "agency",
        entityId: actor.agencyId,
        summary: `Founder & agency profile updated (${updated.founderName || "unnamed founder"}, ${updated.cityCounty || "no city set"}).`,
        after: {
          founderName: updated.founderName,
          founderTitle: updated.founderTitle,
          cityCounty: updated.cityCounty,
          socialLinks: normalizeSocialLinks(updated.socialLinks),
        },
      });
    }

    if (routingChange) {
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "agency_repair_routing_updated",
        entityType: "agency",
        entityId: actor.agencyId,
        summary: `Workspace repair routing: rent ${rentCollectionModeLabel(
          updated.defaultRentCollectionMode
        )}, service provider payment ${repairSettlementModeLabel(
          updated.defaultRepairSettlementMode
        )}, auto-approve limit KSh ${Number(updated.autoApproveRepairLimitKes) || 0}.`,
        after: {
          defaultRentCollectionMode: updated.defaultRentCollectionMode,
          collectionModeDefault: updated.collectionModeDefault,
          defaultRepairSettlementMode: updated.defaultRepairSettlementMode,
          autoApproveRepairLimitKes: Number(updated.autoApproveRepairLimitKes) || 0,
        },
      });
    }

    if (termsChange) {
      const terms = agencyTerms(updated);
      await writeAuditLog({
        agencyId: actor.agencyId,
        actor,
        action: "agency_terms_updated",
        entityType: "agency",
        entityId: actor.agencyId,
        summary: `Agency defaults set: commission ${commissionLabel(terms)}, rent due on the ${ordinal(terms.rentDueDay)}, settlement ${settlementLabel(terms)}.`,
        after: { ...terms },
      });
    }

    return Response.json(
      { agency: sanitizeAgencyRow(updated) },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (error) {
    console.error("[PATCH /api/agency] Error:", error);
    return Response.json(
      {
        error:
          error instanceof Error ? error.message : "Failed to update agency",
      },
      { status: 500 }
    );
  }
}
