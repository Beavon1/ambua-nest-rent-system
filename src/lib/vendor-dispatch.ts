/**
 * Three-party maintenance routing — server-side fan-out.
 *
 * One repair ticket has four interested parties:
 *   • the tenant/caretaker who reported it,
 *   • the agency admin/agent (always told immediately),
 *   • the landlord (always told, with the mode that applies to them),
 *   • the service provider (told only once a fundi is actually dispatched).
 *
 * This module owns that fan-out plus the vendor lookup. It never re-prices
 * anything: it reads the effective property rules, snapshots the settlement mode
 * on the ticket and writes notification records. M-Pesa Till 9597373, the 5%–6%
 * commission engine, viewing/commitment fees and receipts are untouched.
 */
import crypto from "crypto";
import { and, eq, inArray, or } from "drizzle-orm";
import { db } from "@/db";
import {
  agencies,
  agencyUsers,
  maintenanceRequests,
  plots,
  portalAccessLinks,
  pushSubscriptions,
  systemNotifications,
  tenants,
  vendors,
} from "@/db/schema";
import { writeAuditLog } from "./audit";
import { normalizeKenyanPhone } from "./phone";
import { parsePlotIds, portalLinkPath } from "./portal-links";
import { sendFcmToTokens } from "./notifications/fcm";
import { enqueueOutbound } from "./whatsapp-queue";
import { dispatchWhatsApp } from "./whatsapp-dispatch";
import {
  advanceWorkflow,
  decodeMeta,
  encodeMeta,
  repairCategoryLabel,
  type SubmissionPhoto,
} from "./submission-meta";
import { sanitizeMultilineText, sanitizePlainLine } from "./sanitize";
import { repairPhotoUrl, repairPhotoLinksAvailable } from "./repair-photo-links";
import {
  effectiveRepairRules,
  landlordApprovalStatusLabel,
  normalizeRepairSettlementMode,
  pickVendorByPriority,
  repairRoutingNarrative,
  repairSettlementModeLabel,
  rentCollectionModeLabel,
  vendorTradeForRepairCategory,
  withinAutoApproveLimit,
  type EffectiveRepairRules,
  type LandlordApprovalStatus,
  type RentCollectionMode,
  type RepairSettlementMode,
  type VendorCandidate,
  type VendorTrade,
} from "./repair-routing";

export interface RepairAgencyProfile {
  id: string;
  name: string;
  phone: string;
  whatsappAutoSend: boolean;
}

export interface RepairRoutingContext {
  agencyId: string;
  plotId: string;
  plotName: string;
  plotArea: string;
  landlordName: string;
  landlordPhone: string;
  /** Canonical landlord identity key (2547…) used to match a landlord's fundi. */
  landlordKey: string;
  rules: EffectiveRepairRules;
  agency: RepairAgencyProfile;
  vendors: VendorCandidate[];
  /** The landlord's own portal path ('' when no active landlord link exists). */
  landlordPortalPath: string;
  baseUrl: string;
}

function absolute(path: string, baseUrl: string): string {
  if (!path) return "";
  if (/^https?:\/\//i.test(path)) return path;
  const base = (baseUrl || "").trim().replace(/\/+$/, "");
  return base ? `${base}${path}` : path;
}

/** Public origin for links inside messages. Falls back to the production portal. */
export function repairAppBaseUrl(): string {
  return (
    process.env.NEXT_PUBLIC_APP_URL?.trim().replace(/\/+$/, "") ||
    "https://portal.ambuanestrealty.co.ke"
  );
}

/**
 * Loads everything a routing decision needs for one property: the workspace
 * defaults, the property overrides, the fundi directory and the landlord's
 * portal link.
 */
export async function loadRepairRoutingContext(input: {
  agencyId: string;
  plotId: string;
  baseUrl?: string;
}): Promise<RepairRoutingContext | null> {
  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, input.plotId), eq(plots.agencyId, input.agencyId)))
    .limit(1);
  if (!plot) return null;
  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, input.agencyId))
    .limit(1);
  if (!agency) return null;

  const vendorRows = await db
    .select({
      id: vendors.id,
      name: vendors.name,
      trade: vendors.trade,
      area: vendors.area,
      landlordId: vendors.landlordId,
      phone: vendors.phone,
      isActive: vendors.isActive,
    })
    .from(vendors)
    .where(eq(vendors.workspaceId, input.agencyId));

  const landlordKey = normalizeKenyanPhone(plot.landlordPhone);
  const portalPath = await findLandlordPortalPath(input.agencyId, plot, landlordKey);

  return {
    agencyId: input.agencyId,
    plotId: plot.id,
    plotName: plot.name,
    plotArea: plot.location || "",
    landlordName: plot.landlordName || "Landlord",
    landlordPhone: plot.landlordPhone || "",
    landlordKey,
    rules: effectiveRepairRules(plot, agency),
    agency: {
      id: agency.id,
      name: agency.name,
      phone: agency.phone || "",
      whatsappAutoSend: agency.whatsappAutoSend !== false,
    },
    vendors: vendorRows,
    landlordPortalPath: portalPath,
    baseUrl: (input.baseUrl ?? repairAppBaseUrl()).replace(/\/+$/, ""),
  };
}

/** Finds the landlord's own active portal link for this plot ('' when none). */
async function findLandlordPortalPath(
  agencyId: string,
  plot: { id: string; landlordPhone: string },
  landlordKey: string
): Promise<string> {
  try {
    const rows = await db
      .select({
        token: portalAccessLinks.token,
        plotIdsJson: portalAccessLinks.plotIdsJson,
        recipientPhone: portalAccessLinks.recipientPhone,
      })
      .from(portalAccessLinks)
      .where(
        and(
          eq(portalAccessLinks.agencyId, agencyId),
          eq(portalAccessLinks.role, "landlord"),
          eq(portalAccessLinks.isActive, true)
        )
      );
    const scoped = rows.filter((row) => parsePlotIds(row.plotIdsJson).includes(plot.id) && row.token);
    if (!scoped.length) return "";
    const phoneMatch =
      (landlordKey &&
        scoped.find((row) => normalizeKenyanPhone(row.recipientPhone) === landlordKey)) ||
      null;
    const link = phoneMatch ?? scoped[0];
    return portalLinkPath("landlord", link.token);
  } catch {
    return "";
  }
}

/** Absolute URLs for up to three repair photos, using signed capability links. */
export function repairPhotoUrlsFor(
  ticketId: string,
  photos: SubmissionPhoto[] | undefined,
  baseUrl: string
): string[] {
  if (!photos?.length || !repairPhotoLinksAvailable()) return [];
  return photos
    .slice(0, 3)
    .map((photo) => repairPhotoUrl(ticketId, photo.id, { baseUrl }))
    .filter(Boolean);
}

function oneLine(value: unknown, max = 240): string {
  return sanitizePlainLine(typeof value === "string" ? value : String(value ?? ""), max);
}

function multiLine(value: unknown, max = 600): string {
  return sanitizeMultilineText(typeof value === "string" ? value : String(value ?? ""), max);
}

/**
 * Queues the WhatsApp copy, then sends it when the workspace has auto-send on.
 *
 * `whatsapp_outbound_queue` is the durable record either way, so an agency with
 * auto-send paused still sees every message it owes in WhatsApp → Queue and can
 * send them by hand.
 */
async function queueOrSendWhatsApp(input: {
  context: RepairRoutingContext;
  to: string;
  body: string;
  idempotencyKey: string;
  urgent?: boolean;
  createdByName?: string;
}): Promise<"sent" | "queued" | "skipped"> {
  const to = (input.to ?? "").trim();
  if (!to) return "skipped";
  const body = sanitizeMultilineText(input.body, 1800);
  await enqueueOutbound({
    agencyId: input.context.agencyId,
    kind: "notice",
    recipientPhone: to,
    bodyPreview: body,
    relatedType: "notice",
    relatedId: input.idempotencyKey.slice(0, 120),
    createdByName: input.createdByName ?? "Repair dispatch",
  }).catch(() => ({ id: "", templateStatus: "unknown" as const }));
  if (!input.context.agency.whatsappAutoSend) return "queued";
  try {
    const result = await dispatchWhatsApp({
      agencyId: input.context.agencyId,
      to,
      body,
      idempotencyKey: input.idempotencyKey,
      relatedType: "notice",
      urgent: Boolean(input.urgent),
    });
    return result.outcome === "skipped_duplicate" ? "queued" : "sent";
  } catch {
    return "queued";
  }
}

/** In-app notification for the agency desk. */
async function notifyAgencyInApp(input: {
  agencyId: string;
  title: string;
  message: string;
  relatedId: string;
}): Promise<void> {
  await db
    .insert(systemNotifications)
    .values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      recipientRole: "admin",
      category: "maintenance",
      title: input.title.slice(0, 160),
      message: input.message.slice(0, 1000),
      relatedId: input.relatedId,
      isRead: false,
      createdAt: new Date(),
    })
    .catch((error) => {
      console.error("[vendor-dispatch] agency notification failed:", error);
    });
}

/** In-app notification for the landlord's portal bell. */
async function notifyLandlordInApp(input: {
  agencyId: string;
  title: string;
  message: string;
  relatedId: string;
}): Promise<void> {
  await db
    .insert(systemNotifications)
    .values({
      id: `ntf-${crypto.randomUUID().slice(0, 12)}`,
      agencyId: input.agencyId,
      recipientRole: "landlord",
      category: "maintenance",
      title: input.title.slice(0, 160),
      message: input.message.slice(0, 1000),
      relatedId: input.relatedId,
      isRead: false,
      createdAt: new Date(),
    })
    .catch((error) => {
      console.error("[vendor-dispatch] landlord notification failed:", error);
    });
}

/**
 * FCM push to the agency's devices.
 *
 * `push_subscriptions` is keyed by the signed-in user id; staff ids belonging to
 * this workspace are resolved first so one agency's repair alert never lands on
 * another agency's phone. Workspace-owner devices registered without a staff id
 * also receive it.
 */
async function pushToAgencyDesk(input: {
  agencyId: string;
  title: string;
  body: string;
  ticketId: string;
}): Promise<void> {
  try {
    const staff = await db
      .select({ id: agencyUsers.id })
      .from(agencyUsers)
      .where(eq(agencyUsers.agencyId, input.agencyId))
      .limit(500);
    const ids = staff.map((row) => row.id).filter(Boolean);
    const scope = ids.length
      ? and(
          inArray(pushSubscriptions.role, ["admin", "agent"]),
          or(inArray(pushSubscriptions.userId, ids), eq(pushSubscriptions.userId, ""))
        )
      : and(
          inArray(pushSubscriptions.role, ["admin", "agent"]),
          eq(pushSubscriptions.userId, "")
        );
    const rows = await db
      .select({ token: pushSubscriptions.fcmToken })
      .from(pushSubscriptions)
      .where(scope)
      .limit(500);
    const tokens = rows.map((row) => row.token).filter(Boolean);
    if (!tokens.length) return;
    await sendFcmToTokens(tokens, {
      title: input.title.slice(0, 120),
      body: input.body.slice(0, 300),
      url: "/dashboard",
      tag: `repair-${input.ticketId}`.slice(0, 64),
    });
  } catch (error) {
    console.error("[vendor-dispatch] push fan-out failed:", error);
  }
}

function settlementInstruction(rules: EffectiveRepairRules): string {
  if (rules.repairSettlementMode === "landlord_direct") {
    return (
      "You handle and pay the service provider directly. This repair is recorded for information only: " +
      "no deduction will be made from any remittance and no expense will be charged to you."
    );
  }
  if (rules.repairSettlementMode === "deduct_from_remittance") {
    return (
      "The agency pays the service provider and deducts the approved cost from rent collected before " +
      `it pays you the net remittance${rules.autoApproveRepairLimitKes > 0 ? ` (auto-approved up to KSh ${rules.autoApproveRepairLimitKes.toLocaleString("en-KE")})` : ""}.`
    );
  }
  return (
    "The agency advances the money to the service provider and bills you. The cost appears on your " +
    `statement as a reimbursable expense beside commission${rules.autoApproveRepairLimitKes > 0 ? ` (auto-approved up to KSh ${rules.autoApproveRepairLimitKes.toLocaleString("en-KE")})` : ""}.`
  );
}

export interface RepairTicketSummary {
  id: string;
  title: string;
  description: string;
  category: string;
  trade: VendorTrade;
  unitNumber: string;
  tenantPhone: string;
  photos: SubmissionPhoto[];
}

export interface TicketRoutingOutcome {
  rentCollectionMode: RentCollectionMode;
  settlementMode: RepairSettlementMode;
  autoApproveLimitKes: number;
  landlordApprovalStatus: LandlordApprovalStatus;
  vendor: { id: string; name: string; phone: string; trade: string } | null;
  dispatched: boolean;
  reason: string;
}

/**
 * Creates the fan-out for a brand-new ticket and, when the property's rules
 * allow it, dispatches the assigned fundi immediately.
 */
export async function routeNewRepairTicket(input: {
  agencyId: string;
  plotId: string;
  ticket: RepairTicketSummary;
  reportedByName: string;
  estimatedCostKes?: number | null;
  baseUrl?: string;
}): Promise<TicketRoutingOutcome> {
  const context = await loadRepairRoutingContext({
    agencyId: input.agencyId,
    plotId: input.plotId,
    baseUrl: input.baseUrl,
  });
  const rules =
    context?.rules ??
    effectiveRepairRules(null, null);

  if (!context) {
    return {
      rentCollectionMode: rules.rentCollectionMode,
      settlementMode: rules.repairSettlementMode,
      autoApproveLimitKes: rules.autoApproveRepairLimitKes,
      landlordApprovalStatus: "pending",
      vendor: null,
      dispatched: false,
      reason: "property_not_found",
    };
  }

  const trade = vendorTradeForRepairCategory(input.ticket.category);
  const photoUrls = repairPhotoUrlsFor(input.ticket.id, input.ticket.photos, context.baseUrl);
  const estimate =
    input.estimatedCostKes === null || input.estimatedCostKes === undefined
      ? null
      : Math.max(0, Number(input.estimatedCostKes) || 0);

  const candidate = pickVendorByPriority({
    vendors: context.vendors,
    trade,
    landlordKey: context.landlordKey,
    defaultVendorId: rules.defaultVendorId,
    area: context.plotArea,
  });

  const landlordDirect = rules.repairSettlementMode === "landlord_direct";
  const canAutoDispatch = Boolean(
    !landlordDirect &&
      candidate &&
      rules.autoDispatchAssignedVendor &&
      withinAutoApproveLimit(estimate ?? 0, rules.autoApproveRepairLimitKes)
  );

  const approvalStatus: LandlordApprovalStatus = canAutoDispatch
    ? "auto_approved_under_limit"
    : "pending";
  const now = new Date();

  await db
    .update(maintenanceRequests)
    .set({
      settlementMode: rules.repairSettlementMode,
      landlordApprovalStatus: approvalStatus,
      ...(estimate !== null ? { estimatedCostKes: estimate } : {}),
      ...(canAutoDispatch && candidate
        ? { vendorId: candidate.id, vendorDispatchedAt: now }
        : {}),
      agentNotifiedAt: now,
      landlordNotifiedAt: now,
      updatedAt: now,
    })
    .where(
      and(
        eq(maintenanceRequests.id, input.ticket.id),
        eq(maintenanceRequests.agencyId, input.agencyId)
      )
    );

  const photoLine = photoUrls.length ? `\nPhotos: ${photoUrls.join("\n")}` : "";
  const modeLine = `Rent flow: ${rentCollectionModeLabel(rules.rentCollectionMode)} · Service provider payment: ${repairSettlementModeLabel(
    rules.repairSettlementMode
  )}`;
  const summary = multiLine(input.ticket.description, 300) || repairCategoryLabel(input.ticket.category);
  const unitLine = input.ticket.unitNumber ? `Unit ${input.ticket.unitNumber}` : "Whole property";

  // ---- 1. Agency admin / agent: in-app + push + WhatsApp queue -------------
  await notifyAgencyInApp({
    agencyId: context.agencyId,
    title: `Repair raised — ${context.plotName}${input.ticket.unitNumber ? ` · Unit ${input.ticket.unitNumber}` : ""}`,
    message: [
      `${input.reportedByName} reported “${input.ticket.title}” (${repairCategoryLabel(input.ticket.category)}).`,
      `${unitLine}${input.ticket.tenantPhone ? ` · Tenant ${input.ticket.tenantPhone}` : ""}`,
      summary,
      modeLine,
      canAutoDispatch && candidate
        ? `Dispatched ${candidate.name} (${candidate.trade}) automatically — under the KSh ${rules.autoApproveRepairLimitKes.toLocaleString("en-KE")} limit.`
        : landlordDirect
          ? "Landlord pays the fundi directly. Awaiting their choice: agency fundi or their own."
          : "Awaiting landlord approval before dispatch.",
    ]
      .filter(Boolean)
      .join(" "),
    relatedId: input.ticket.id,
  });
  void pushToAgencyDesk({
    agencyId: context.agencyId,
    title: `Repair: ${context.plotName}${input.ticket.unitNumber ? ` · ${input.ticket.unitNumber}` : ""}`,
    body: [`${input.ticket.title}.`, unitLine, modeLine].filter(Boolean).join(" "),
    ticketId: input.ticket.id,
  });
  await queueOrSendWhatsApp({
    context,
    to: context.agency.phone,
    body: [
      `*Maintenance request — ${context.agency.name}*`,
      `${input.ticket.title} · ${context.plotName} · ${unitLine}`,
      `Reported by ${input.reportedByName}${input.ticket.tenantPhone ? ` · Tenant ${input.ticket.tenantPhone}` : ""}`,
      summary,
      modeLine,
      canAutoDispatch && candidate
        ? `Auto-dispatched: ${candidate.name} (${candidate.trade}) · ${candidate.phone}`
        : landlordDirect
          ? "Landlord pays the service provider directly — awaiting their choice."
          : "Awaiting landlord approval before dispatch.",
      photoLine.trim(),
      `Open the dashboard → Repairs & Fundis.`,
    ]
      .filter(Boolean)
      .join("\n"),
    idempotencyKey: `maintenance:${input.ticket.id}:agency`,
    urgent: Boolean(canAutoDispatch),
    createdByName: input.reportedByName,
  });

  // ---- 2. Landlord: portal + WhatsApp queue --------------------------------
  const landlordNote = settlementInstruction(rules);
  const portalLine = context.landlordPortalPath
    ? `\nOpen your portal: ${absolute(context.landlordPortalPath, context.baseUrl)}`
    : "";
  const canDecide = approvalStatus === "pending";
  await notifyLandlordInApp({
    agencyId: context.agencyId,
    title: `Repair on ${context.plotName}: ${input.ticket.title}`,
    message: [
      `${unitLine}. ${summary}.`,
      landlordNote,
      photoUrls.length ? `Photos: ${photoUrls.join(" ")}` : "",
      canDecide
        ? "Choose “Approve Agency Fundi” or “I Will Send My Own Fundi” in your portal."
        : `A fundi has been dispatched: ${candidate?.name ?? ""}.`,
    ]
      .filter(Boolean)
      .join(" "),
    relatedId: input.ticket.id,
  });
  await queueOrSendWhatsApp({
    context,
    to: context.landlordPhone,
    body: [
      `*Repair on ${context.plotName}*`,
      `${input.ticket.title} · ${unitLine}`,
      summary,
      "",
      landlordNote,
      photoLine.trim(),
      canDecide
        ? "Reply in your portal: *Approve Agency Fundi* or *I Will Send My Own Fundi*."
        : `Dispatched: ${candidate?.name ?? "agency fundi"}${candidate?.phone ? ` · ${candidate.phone}` : ""}.`,
      portalLine.trim(),
    ]
      .filter(Boolean)
      .join("\n"),
    idempotencyKey: `maintenance:${input.ticket.id}:landlord`,
    urgent: Boolean(canAutoDispatch),
    createdByName: input.reportedByName,
  });

  // ---- 3. Service provider: only when actually dispatched ------------------
  if (canAutoDispatch && candidate) {
    await sendVendorJob(context, {
      ticket: input.ticket,
      vendor: candidate,
      photoUrls,
      settlementMode: rules.repairSettlementMode,
      approvalStatus,
      actorName: "Auto-dispatch",
    });
    await notifyAgencyInApp({
      agencyId: context.agencyId,
      title: `Fundi dispatched — ${context.plotName}`,
      message: `${candidate.name} (${candidate.trade}) has been sent “${input.ticket.title}” automatically under the KSh ${rules.autoApproveRepairLimitKes.toLocaleString("en-KE")} limit.`,
      relatedId: input.ticket.id,
    });
  }

  await writeAuditLog({
    agencyId: context.agencyId,
    actorRole: "system",
    actorName: "Repair router",
    actorPortal: "system",
    action: "maintenance.routed",
    entityType: "maintenance_request",
    entityId: input.ticket.id,
    summary: `Repair “${input.ticket.title}” routed: rent ${rentCollectionModeLabel(
      rules.rentCollectionMode
    )}, settlement ${repairSettlementModeLabel(rules.repairSettlementMode)}, landlord approval ${landlordApprovalStatusLabel(
      approvalStatus
    )}${candidate && canAutoDispatch ? `, dispatched to ${candidate.name}` : ""}.`,
    after: {
      settlementMode: rules.repairSettlementMode,
      rentCollectionMode: rules.rentCollectionMode,
      autoApproveRepairLimitKes: rules.autoApproveRepairLimitKes,
      landlordApprovalStatus: approvalStatus,
      vendorId: candidate && canAutoDispatch ? candidate.id : "",
    },
    metadata: { source: "portal_link" },
  }).catch(() => undefined);

  return {
    rentCollectionMode: rules.rentCollectionMode,
    settlementMode: rules.repairSettlementMode,
    autoApproveLimitKes: rules.autoApproveRepairLimitKes,
    landlordApprovalStatus: approvalStatus,
    vendor: candidate
      ? { id: candidate.id, name: candidate.name, phone: candidate.phone ?? "", trade: candidate.trade }
      : null,
    dispatched: canAutoDispatch,
    reason: canAutoDispatch
      ? "auto_approved_under_limit"
      : landlordDirect
        ? "landlord_direct"
        : candidate
          ? "awaiting_landlord_approval"
          : "no_vendor",
  };
}

/** Sends the job card to the service provider (queue + auto-send policy). */
async function sendVendorJob(
  context: RepairRoutingContext,
  input: {
    ticket: RepairTicketSummary;
    vendor: VendorCandidate;
    photoUrls: string[];
    settlementMode: RepairSettlementMode;
    approvalStatus: LandlordApprovalStatus;
    actorName: string;
    note?: string;
  }
): Promise<void> {
  const [vendorRow] = await db
    .select({ phone: vendors.phone, area: vendors.area })
    .from(vendors)
    .where(and(eq(vendors.id, input.vendor.id), eq(vendors.workspaceId, context.agencyId)))
    .limit(1);
  const phone = vendorRow?.phone ?? "";
  if (!phone) return;

  const unitLine = input.ticket.unitNumber ? `Unit ${input.ticket.unitNumber}` : "Whole property";
  const body = [
    `*Job: ${input.ticket.title}*`,
    `${context.plotName} — ${unitLine}${context.plotArea ? ` · ${context.plotArea}` : ""}`,
    `Reported by ${input.actorName}`,
    multiLine(input.ticket.description, 400),
    input.ticket.tenantPhone ? `Tenant contact: ${input.ticket.tenantPhone}` : "",
    input.photoUrls.length ? `Repair photos: ${input.photoUrls.join("\n")}` : "",
    "",
    `Payment: ${repairSettlementModeLabel(input.settlementMode)} (${landlordApprovalStatusLabel(
      input.approvalStatus
    )}).`,
    input.note ? `Office note: ${oneLine(input.note, 200)}` : "",
    `Please confirm with ${context.agency.name}${context.agency.phone ? ` on ${context.agency.phone}` : ""}.`,
  ]
    .filter(Boolean)
    .join("\n");

  await queueOrSendWhatsApp({
    context,
    to: phone,
    body,
    idempotencyKey: `maintenance:${input.ticket.id}:vendor:${input.vendor.id}`,
    urgent: true,
    createdByName: input.actorName,
  });
}

export interface DispatchTicketResult {
  ok: boolean;
  reason: string;
  vendor: { id: string; name: string; phone: string; trade: string } | null;
  settlementMode: RepairSettlementMode;
  approvalStatus: LandlordApprovalStatus;
}

/**
 * Dispatch (or reassign) a ticket to a fundi.
 *
 * Used by the 1-click "Dispatch / Reassign Fundi" control, by landlord
 * approvals and by the automatic in-limit path. Reassigning stamps a fresh
 * `vendor_dispatched_at` and messages the new provider; the previous provider is
 * recorded in the audit trail rather than messaged again.
 */
export async function dispatchRepairTicket(input: {
  agencyId: string;
  ticketId: string;
  actorName: string;
  actorRole: string;
  /** Explicit pick; omitted = resolve by the agreed lookup priority. */
  vendorId?: string | null;
  estimatedCostKes?: number | null;
  approvalStatus?: LandlordApprovalStatus;
  note?: string;
  baseUrl?: string;
}): Promise<DispatchTicketResult> {
  const [ticket] = await db
    .select()
    .from(maintenanceRequests)
    .where(
      and(
        eq(maintenanceRequests.id, input.ticketId),
        eq(maintenanceRequests.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!ticket) {
    return {
      ok: false,
      reason: "ticket_not_found",
      vendor: null,
      settlementMode: "landlord_direct",
      approvalStatus: "pending",
    };
  }

  const context = await loadRepairRoutingContext({
    agencyId: input.agencyId,
    plotId: ticket.plotId,
    baseUrl: input.baseUrl,
  });
  const { text, meta } = decodeMeta(ticket.description);
  const category = meta?.category ?? "other";
  const trade = vendorTradeForRepairCategory(category);
  const rules = context?.rules ?? effectiveRepairRules(null, null);
  const settlementMode =
    normalizeRepairSettlementMode(ticket.settlementMode) ?? rules.repairSettlementMode;

  if (!context) {
    return {
      ok: false,
      reason: "property_not_found",
      vendor: null,
      settlementMode,
      approvalStatus: "pending",
    };
  }

  const vendor = pickVendorByPriority({
    vendors: context.vendors,
    trade,
    landlordKey: context.landlordKey,
    defaultVendorId: rules.defaultVendorId,
    area: context.plotArea,
    preferredVendorId: input.vendorId ?? ticket.vendorId ?? "",
  });
  if (!vendor) {
    return {
      ok: false,
      reason: "no_vendor",
      vendor: null,
      settlementMode,
      approvalStatus: (ticket.landlordApprovalStatus as LandlordApprovalStatus) ?? "pending",
    };
  }
  const [vendorRow] = await db
    .select({ phone: vendors.phone })
    .from(vendors)
    .where(eq(vendors.id, vendor.id))
    .limit(1);
  if (!vendorRow?.phone) {
    return {
      ok: false,
      reason: "vendor_has_no_phone",
      vendor: { id: vendor.id, name: vendor.name, phone: "", trade: vendor.trade },
      settlementMode,
      approvalStatus: (ticket.landlordApprovalStatus as LandlordApprovalStatus) ?? "pending",
    };
  }

  const approvalStatus: LandlordApprovalStatus =
    input.approvalStatus ??
    (ticket.landlordApprovalStatus === "auto_approved_under_limit"
      ? "auto_approved_under_limit"
      : "approved");
  const estimate =
    input.estimatedCostKes === null || input.estimatedCostKes === undefined
      ? null
      : Math.max(0, Number(input.estimatedCostKes) || 0);
  const now = new Date();
  const reassigning = Boolean(ticket.vendorId) && ticket.vendorId !== vendor.id;

  await db
    .update(maintenanceRequests)
    .set({
      vendorId: vendor.id,
      vendorDispatchedAt: now,
      landlordApprovalStatus: approvalStatus,
      settlementMode,
      ...(estimate !== null ? { estimatedCostKes: estimate } : {}),
      updatedAt: now,
    })
    .where(
      and(
        eq(maintenanceRequests.id, ticket.id),
        eq(maintenanceRequests.agencyId, input.agencyId)
      )
    );

  const photoUrls = repairPhotoUrlsFor(ticket.id, meta?.photos, context.baseUrl);
  const unitLine = ticket.unitNumber ? `Unit ${ticket.unitNumber}` : "Whole property";

  await sendVendorJob(context, {
    ticket: {
      id: ticket.id,
      title: ticket.title,
      description: text,
      category,
      trade,
      unitNumber: ticket.unitNumber,
      tenantPhone: await tenantPhoneFor(ticket.tenantId),
      photos: meta?.photos ?? [],
    },
    vendor,
    photoUrls,
    settlementMode,
    approvalStatus,
    actorName: input.actorName,
    note: input.note,
  });

  // Both the agency and the landlord are told who is coming.
  await notifyAgencyInApp({
    agencyId: input.agencyId,
    title: `${reassigning ? "Fundi reassigned" : "Fundi dispatched"} — ${context.plotName}`,
    message: `${input.actorName} ${reassigning ? "reassigned" : "dispatched"} ${vendor.name} (${vendor.trade}) to “${ticket.title}” · ${unitLine}. Settlement: ${repairSettlementModeLabel(settlementMode)}.`,
    relatedId: ticket.id,
  });
  await notifyLandlordInApp({
    agencyId: input.agencyId,
    title: `Fundi assigned on ${context.plotName}`,
    message: `${vendor.name} (${vendor.trade}) is handling “${ticket.title}” · ${unitLine}. ${settlementInstruction({
      ...rules,
      repairSettlementMode: settlementMode,
    })}`,
    relatedId: ticket.id,
  });
  await queueOrSendWhatsApp({
    context,
    to: context.landlordPhone,
    body: [
      `*Fundi assigned — ${context.plotName}*`,
      `${ticket.title} · ${unitLine}`,
      `Service provider: ${vendor.name} (${vendor.trade})${vendorRow.phone ? ` · ${vendorRow.phone}` : ""}.`,
      settlementInstruction({ ...rules, repairSettlementMode: settlementMode }),
    ]
      .filter(Boolean)
      .join("\n"),
    idempotencyKey: `maintenance:${ticket.id}:landlord:dispatch:${vendor.id}`,
    urgent: true,
    createdByName: input.actorName,
  });

  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: input.actorRole,
    actorName: input.actorName,
    action: reassigning ? "maintenance.vendor_reassigned" : "maintenance.vendor_dispatched",
    entityType: "maintenance_request",
    entityId: ticket.id,
    summary: `${reassigning ? "Reassigned" : "Dispatched"} “${ticket.title}” to ${vendor.name} (${vendor.trade}) — settlement ${repairSettlementModeLabel(settlementMode)}, landlord status ${landlordApprovalStatusLabel(approvalStatus)}.`,
    before: { vendorId: ticket.vendorId ?? "", settlementMode: ticket.settlementMode },
    after: { vendorId: vendor.id, settlementMode, approvalStatus, estimatedCostKes: estimate },
  }).catch(() => undefined);

  return {
    ok: true,
    reason: reassigning ? "reassigned" : "dispatched",
    vendor: { id: vendor.id, name: vendor.name, phone: vendorRow.phone, trade: vendor.trade },
    settlementMode,
    approvalStatus,
  };
}

/** Looks up the tenant's phone for the job card (best effort). */
async function tenantPhoneFor(tenantId: string): Promise<string> {
  if (!tenantId) return "";
  try {
    const [row] = await db
      .select({ phone: tenants.phone })
      .from(tenants)
      .where(eq(tenants.id, tenantId))
      .limit(1);
    return row?.phone ?? "";
  } catch {
    return "";
  }
}


/**
 * Mirrors a landlord decision into the legacy `pending_landlord_approval`
 * workflow envelope, but only when the office had already released the ticket
 * to the landlord (stage `pending_landlord_approval`). Earlier stages
 * (`tenant_submitted`, `admin_reviewed`, …) belong to the office and are never
 * touched, so the submissions screen and these quick actions cannot disagree
 * about who has already acted. No money is recalculated here.
 */
async function syncLandlordWorkflow(input: {
  agencyId: string;
  ticketId: string;
  description: string | null;
  actorName: string;
  decision: "approve_agency_fundi" | "landlord_self_handling";
  note?: string;
}): Promise<void> {
  try {
    const { text, meta } = decodeMeta(input.description);
    if (!meta || meta.workflow !== "pending_landlord_approval") return;
    const now = new Date();
    const note =
      input.note ||
      (input.decision === "landlord_self_handling"
        ? "Landlord will send their own fundi"
        : "Landlord approved the agency fundi");
    const next = advanceWorkflow(
      {
        ...meta,
        landlord: {
          decision: "approved",
          note,
          at: now.toISOString(),
          byToken: meta.submittedByToken ?? "",
          byName: input.actorName,
        },
      },
      "approved",
      { by: input.actorName, role: "landlord", note },
      now
    );
    await db
      .update(maintenanceRequests)
      .set({ description: encodeMeta(text, next) })
      .where(
        and(
          eq(maintenanceRequests.id, input.ticketId),
          eq(maintenanceRequests.agencyId, input.agencyId)
        )
      );
  } catch {
    // The workflow envelope is a convenience mirror; a failure here must never
    // block the decision itself.
  }
}

/**
 * Records the landlord's decision from their portal.
 *   • approve_agency_fundi → approve, then dispatch the assigned fundi
 *   • landlord_self_handling → record that the landlord is sending their own fundi
 */
export async function recordLandlordRepairDecision(input: {
  agencyId: string;
  ticketId: string;
  plotId: string;
  landlordName: string;
  decision: "approve_agency_fundi" | "landlord_self_handling";
  note?: string;
  baseUrl?: string;
}): Promise<{
  ok: boolean;
  reason: string;
  approvalStatus: LandlordApprovalStatus;
  vendor: { id: string; name: string; phone: string; trade: string } | null;
}> {
  const [ticket] = await db
    .select()
    .from(maintenanceRequests)
    .where(
      and(
        eq(maintenanceRequests.id, input.ticketId),
        eq(maintenanceRequests.agencyId, input.agencyId)
      )
    )
    .limit(1);
  if (!ticket) {
    return { ok: false, reason: "ticket_not_found", approvalStatus: "pending", vendor: null };
  }

  const context = await loadRepairRoutingContext({
    agencyId: input.agencyId,
    plotId: ticket.plotId,
    baseUrl: input.baseUrl,
  });
  if (!context) {
    return { ok: false, reason: "property_not_found", approvalStatus: "pending", vendor: null };
  }

  const actorName = input.landlordName || "Landlord";

  if (input.decision === "landlord_self_handling") {
    const now = new Date();
    await db
      .update(maintenanceRequests)
      .set({
        landlordApprovalStatus: "landlord_self_handling",
        updatedAt: now,
      })
      .where(
        and(
          eq(maintenanceRequests.id, ticket.id),
          eq(maintenanceRequests.agencyId, input.agencyId)
        )
      );
    await syncLandlordWorkflow({
      agencyId: input.agencyId,
      ticketId: ticket.id,
      description: ticket.description,
      actorName,
      decision: "landlord_self_handling",
      note: input.note,
    });
    await notifyAgencyInApp({
      agencyId: input.agencyId,
      title: `Landlord handling repair — ${context.plotName}`,
      message: `${actorName} will send their own fundi for “${ticket.title}”. No agency dispatch. ${input.note ? `Note: ${oneLine(input.note, 300)}` : ""}`,
      relatedId: ticket.id,
    });
    await queueOrSendWhatsApp({
      context,
      to: context.agency.phone,
      body: [
        `*Landlord handling repair — ${context.plotName}*`,
        `${ticket.title}${ticket.unitNumber ? ` · Unit ${ticket.unitNumber}` : ""}`,
        `${actorName} will send their own fundi. Do not dispatch an agency fundi.`,
        input.note ? `Note: ${oneLine(input.note, 300)}` : "",
      ]
        .filter(Boolean)
        .join("\n"),
      idempotencyKey: `maintenance:${ticket.id}:landlord_self_handling`,
      urgent: true,
      createdByName: actorName,
    });
    await writeAuditLog({
      agencyId: input.agencyId,
      actorRole: "landlord",
      actorName,
      actorPortal: "landlord",
      action: "maintenance.landlord_self_handling",
      entityType: "maintenance_request",
      entityId: ticket.id,
      summary: `${actorName} chose to send their own fundi for “${ticket.title}”.`,
      after: { landlordApprovalStatus: "landlord_self_handling", note: input.note ?? "" },
    }).catch(() => undefined);
    return { ok: true, reason: "landlord_self_handling", approvalStatus: "landlord_self_handling", vendor: null };
  }

  // Approve the agency fundi: mark approved first so the audit trail is honest
  // even when there is no fundi to dispatch yet.
  const now = new Date();
  await db
    .update(maintenanceRequests)
    .set({ landlordApprovalStatus: "approved", updatedAt: now })
    .where(
      and(
        eq(maintenanceRequests.id, ticket.id),
        eq(maintenanceRequests.agencyId, input.agencyId)
      )
    );
  await writeAuditLog({
    agencyId: input.agencyId,
    actorRole: "landlord",
    actorName,
    actorPortal: "landlord",
    action: "maintenance.landlord_approved_fundi",
    entityType: "maintenance_request",
    entityId: ticket.id,
    summary: `${actorName} approved the agency fundi for “${ticket.title}”.`,
    after: { landlordApprovalStatus: "approved", note: input.note ?? "" },
  }).catch(() => undefined);

  await syncLandlordWorkflow({
    agencyId: input.agencyId,
    ticketId: ticket.id,
    description: ticket.description,
    actorName,
    decision: "approve_agency_fundi",
    note: input.note,
  });

  const dispatched = await dispatchRepairTicket({
    agencyId: input.agencyId,
    ticketId: ticket.id,
    actorName,
    actorRole: "landlord",
    approvalStatus: "approved",
    note: input.note,
    baseUrl: input.baseUrl,
  });

  return {
    ok: true,
    reason: dispatched.ok ? "approved_and_dispatched" : `approved_${dispatched.reason}`,
    approvalStatus: "approved",
    vendor: dispatched.vendor,
  };
}

/** Vendors console helper: the label a ticket shows for its current settings. */
export function repairRoutingSummary(rules: EffectiveRepairRules): string {
  return repairRoutingNarrative(rules);
}
