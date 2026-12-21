/**
 * Reads the structured portal submissions back out of their host tables.
 *
 * Caretaker submissions and the landlord approval queue are spread across the
 * tables that already existed (maintenance requests, M-Pesa submissions, water
 * meter snapshots, house inspections, vacate notices, remittances). This module
 * normalises them into one shape so the caretaker portal, the admin review
 * screen and the landlord approval queue all render the same records with the
 * same 3-stage workflow badge.
 *
 * Read-only: nothing here writes, and no money field is recomputed.
 */
import { and, desc, eq, inArray } from "drizzle-orm";
import { db } from "@/db";
import {
  houseInspections,
  maintenanceRequests,
  mpesaSubmissions,
  remittances,
  tenants,
  vacateNotices,
  waterReminders,
} from "@/db/schema";
import {
  decodeMeta,
  type ChecklistState,
  type SubmissionKind,
  type SubmissionMeta,
  type WorkflowStage,
} from "./submission-meta";

export interface PortalSubmissionEntry {
  /** Table that owns the record: used by the decision endpoints. */
  source: "maintenance" | "mpesa" | "water" | "inspection" | "vacate" | "remittance";
  id: string;
  kind: SubmissionKind;
  workflow: WorkflowStage;
  title: string;
  detail: string;
  plotId: string;
  unitNumber: string;
  tenantName: string;
  createdAt: string;
  photos: string[];
  scope: string;
  category: string;
  amount: number;
  reference: string;
  adminNotes: string;
  estimate: number;
  checklist: Partial<Record<"keys" | "locks" | "switches" | "paint" | "cleanliness", ChecklistState>> | null;
  meter: SubmissionMeta["meter"] | null;
  keyHandoff: SubmissionMeta["keyHandoff"] | null;
  deposit: SubmissionMeta["deposit"] | null;
  landlord: SubmissionMeta["landlord"] | null;
  submittedByName: string;
  priority: string;
  /** True when a landlord may act on this row right now. */
  awaitingLandlord: boolean;
}

const PHOTO_PREFIX = "data:image/";

function iso(value: Date | string | null | undefined): string {
  if (!value) return "";
  if (value instanceof Date) return value.toISOString();
  return String(value);
}

function baseEntry(): Omit<PortalSubmissionEntry, "source" | "id" | "kind" | "title"> {
  return {
    workflow: "caretaker_submitted",
    detail: "",
    plotId: "",
    unitNumber: "",
    tenantName: "",
    createdAt: "",
    photos: [],
    scope: "",
    category: "",
    amount: 0,
    reference: "",
    adminNotes: "",
    estimate: 0,
    checklist: null,
    meter: null,
    keyHandoff: null,
    deposit: null,
    landlord: null,
    submittedByName: "",
    priority: "",
    awaitingLandlord: false,
  };
}

/** Human label for each kind, used in the admin and landlord lists. */
export const KIND_LABELS: Record<SubmissionKind, string> = {
  repair: "Repair / compound issue",
  vacate_intent: "Vacate intent",
  turnover: "Unit turnover-ready",
  meter: "Meter reading",
  checklist: "Condition checklist",
  mpesa_paste: "M-Pesa paste",
  deposit_settlement: "Deposit settlement",
  statement_ack: "Statement acknowledgement",
  eviction_authorization: "Eviction / notice-to-vacate",
};

/**
 * Loads every caretaker/portal submission for the given plots, newest first.
 */
export async function collectPlotSubmissions(
  agencyId: string,
  plotIds: string[],
  limit = 60,
  options?: { includeRemittances?: boolean; tenantId?: string }
): Promise<PortalSubmissionEntry[]> {
  if (plotIds.length === 0) return [];
  const includeRemittances = options?.includeRemittances !== false;
  const scopedTenantId = (options?.tenantId ?? "").trim();

  if (scopedTenantId) {
    // Strictly tenant-scoped view: only their own maintenance tickets and payment references.
    const [tenantRows, tickets, pastes] = await Promise.all([
      db
        .select({
          id: tenants.id,
          plotId: tenants.plotId,
          unitNumber: tenants.unitNumber,
          fullName: tenants.fullName,
        })
        .from(tenants)
        .where(and(eq(tenants.agencyId, agencyId), eq(tenants.id, scopedTenantId)))
        .limit(1),
      db
        .select()
        .from(maintenanceRequests)
        .where(
          and(
            eq(maintenanceRequests.agencyId, agencyId),
            eq(maintenanceRequests.tenantId, scopedTenantId)
          )
        )
        .orderBy(desc(maintenanceRequests.createdAt))
        .limit(limit),
      db
        .select()
        .from(mpesaSubmissions)
        .where(
          and(
            eq(mpesaSubmissions.agencyId, agencyId),
            eq(mpesaSubmissions.tenantId, scopedTenantId)
          )
        )
        .orderBy(desc(mpesaSubmissions.createdAt))
        .limit(limit),
    ]);
    const tenant = tenantRows[0];
    const entries: PortalSubmissionEntry[] = [];
    for (const ticket of tickets) {
      const { text, meta } = decodeMeta(ticket.description);
      entries.push({
        ...baseEntry(),
        source: "maintenance",
        id: ticket.id,
        kind: meta?.kind ?? "repair",
        workflow: meta?.workflow ?? "caretaker_submitted",
        title: ticket.title,
        detail: text || ticket.description || "",
        plotId: ticket.plotId,
        unitNumber: ticket.unitNumber || tenant?.unitNumber || "",
        tenantName: tenant?.fullName ?? "",
        createdAt: iso(ticket.createdAt),
        photos: (meta?.photos ?? []).map((photo) => photo.dataUrl),
        scope: meta?.scope ?? "",
        category: meta?.category ?? "",
        adminNotes: meta?.adminNotes ?? "",
        submittedByName: ticket.reportedByName || "",
        priority: ticket.priority,
        awaitingLandlord: false,
      });
    }
    for (const paste of pastes) {
      const { text } = decodeMeta(paste.rawMessage);
      entries.push({
        ...baseEntry(),
        source: "mpesa",
        id: paste.id,
        kind: "mpesa_paste",
        workflow:
          paste.status === "approved"
            ? "approved"
            : paste.status === "rejected"
              ? "rejected"
              : "caretaker_submitted",
        title: `M-Pesa ${paste.mpesaCode || "reference"}`,
        detail: text || paste.rawMessage,
        plotId: paste.plotId,
        unitNumber: tenant?.unitNumber ?? "",
        tenantName: tenant?.fullName ?? "",
        createdAt: iso(paste.createdAt),
        amount: Number(paste.parsedAmount) || 0,
        reference: paste.mpesaCode,
        submittedByName: paste.submittedByName,
        awaitingLandlord: false,
        adminNotes: paste.rejectionReason || "",
      });
    }
    return entries
      .filter((entry) => entry.createdAt)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
      .slice(0, limit);
  }

  const [tenantRows, tickets, pastes, meters, inspections, vacates, remits] =
    await Promise.all([
      db
        .select({
          id: tenants.id,
          plotId: tenants.plotId,
          unitNumber: tenants.unitNumber,
          fullName: tenants.fullName,
        })
        .from(tenants)
        .where(eq(tenants.agencyId, agencyId)),
      db
        .select()
        .from(maintenanceRequests)
        .where(
          and(
            eq(maintenanceRequests.agencyId, agencyId),
            inArray(maintenanceRequests.plotId, plotIds)
          )
        )
        .orderBy(desc(maintenanceRequests.createdAt))
        .limit(limit),
      db
        .select()
        .from(mpesaSubmissions)
        .where(
          and(
            eq(mpesaSubmissions.agencyId, agencyId),
            inArray(mpesaSubmissions.plotId, plotIds)
          )
        )
        .orderBy(desc(mpesaSubmissions.createdAt))
        .limit(limit),
      db
        .select()
        .from(waterReminders)
        .where(
          and(
            eq(waterReminders.agencyId, agencyId),
            inArray(waterReminders.plotId, plotIds),
            eq(waterReminders.status, "meter_snapshot")
          )
        )
        .orderBy(desc(waterReminders.createdAt))
        .limit(limit),
      db
        .select()
        .from(houseInspections)
        .where(
          and(
            eq(houseInspections.agencyId, agencyId),
            inArray(houseInspections.plotId, plotIds)
          )
        )
        .orderBy(desc(houseInspections.updatedAt))
        .limit(limit),
      db
        .select()
        .from(vacateNotices)
        .where(
          and(
            eq(vacateNotices.agencyId, agencyId),
            inArray(vacateNotices.plotId, plotIds)
          )
        )
        .orderBy(desc(vacateNotices.createdAt))
        .limit(limit),
      includeRemittances
        ? db
            .select()
            .from(remittances)
            .where(
              and(
                eq(remittances.agencyId, agencyId),
                inArray(remittances.plotId, plotIds)
              )
            )
            .orderBy(desc(remittances.createdAt))
            .limit(limit)
        : Promise.resolve([]),
    ]);

  const tenantMap = new Map(tenantRows.map((row) => [row.id, row]));
  const entries: PortalSubmissionEntry[] = [];

  for (const ticket of tickets) {
    const { text, meta } = decodeMeta(ticket.description);
    const tenant = tenantMap.get(ticket.tenantId);
    entries.push({
      ...baseEntry(),
      source: "maintenance",
      id: ticket.id,
      kind: meta?.kind ?? "repair",
      workflow: meta?.workflow ?? "caretaker_submitted",
      title: ticket.title,
      detail: text || ticket.description || "",
      plotId: ticket.plotId,
      unitNumber: ticket.unitNumber || tenant?.unitNumber || "",
      tenantName: tenant?.fullName ?? "",
      createdAt: iso(ticket.createdAt),
      photos: (meta?.photos ?? []).map((photo) => photo.dataUrl),
      scope: meta?.scope ?? "",
      category: meta?.category ?? "",
      amount: 0,
      adminNotes: meta?.adminNotes ?? "",
      estimate: meta?.estimate ?? 0,
      landlord: meta?.landlord ?? null,
      submittedByName: ticket.reportedByName || "",
      priority: ticket.priority,
      awaitingLandlord: meta?.workflow === "pending_landlord_approval",
    });
  }

  for (const paste of pastes) {
    const { text, meta } = decodeMeta(paste.rawMessage);
    const tenant = tenantMap.get(paste.tenantId);
    entries.push({
      ...baseEntry(),
      source: "mpesa",
      id: paste.id,
      kind: "mpesa_paste",
      workflow:
        paste.status === "approved"
          ? "approved"
          : paste.status === "rejected"
            ? "rejected"
            : "caretaker_submitted",
      title: `M-Pesa ${paste.mpesaCode || "paste"}`,
      detail: text || paste.rawMessage,
      plotId: paste.plotId,
      unitNumber: tenant?.unitNumber ?? "",
      tenantName: tenant?.fullName ?? "",
      createdAt: iso(paste.createdAt),
      amount: Number(paste.parsedAmount) || 0,
      reference: paste.mpesaCode,
      submittedByName: paste.submittedByName,
      // Deliberately never awaiting landlord: only an admin reconciles money.
      awaitingLandlord: false,
      adminNotes: paste.rejectionReason || "",
    });
    void meta;
  }

  for (const meter of meters) {
    const { text, meta } = decodeMeta(meter.messageBody);
    entries.push({
      ...baseEntry(),
      source: "water",
      id: meter.id,
      kind: "meter",
      workflow: meta?.workflow ?? "caretaker_submitted",
      title: `Meter reading — ${meter.billingMonth || "current month"}`,
      detail: text || meter.messageBody,
      plotId: meter.plotId,
      unitNumber: meter.unitNumber,
      createdAt: iso(meter.createdAt),
      meter: meta?.meter ?? null,
      photos: meta?.meter?.photo ? [meta.meter.photo] : [],
      submittedByName: meter.createdBy,
    });
  }

  for (const inspection of inspections) {
    const tenant = tenantMap.get(inspection.tenantId);
    const candidates: { note: string; fallbackKind: SubmissionKind; fallbackTitle: string }[] = [
      { note: inspection.moveInNotes, fallbackKind: "checklist", fallbackTitle: "Move-in checklist" },
      { note: inspection.moveOutNotes, fallbackKind: "checklist", fallbackTitle: "Move-out checklist" },
    ];
    for (const candidate of candidates) {
      const { text, meta } = decodeMeta(candidate.note);
      if (!text && !meta) continue;
      const kind = meta?.kind ?? candidate.fallbackKind;
      entries.push({
        ...baseEntry(),
        source: "inspection",
        id: inspection.id,
        kind,
        workflow: meta?.workflow ?? "caretaker_submitted",
        title:
          kind === "turnover"
            ? "Unit turnover-ready"
            : candidate.fallbackTitle,
        detail: text,
        plotId: inspection.plotId,
        unitNumber: tenant?.unitNumber ?? "",
        tenantName: tenant?.fullName ?? "",
        createdAt: iso(inspection.updatedAt),
        photos: (meta?.photos ?? []).map((photo) => photo.dataUrl),
        checklist: meta?.checklist ?? null,
        keyHandoff: meta?.keyHandoff ?? null,
        meter: meta?.meter ?? null,
        deposit: meta?.deposit ?? null,
        landlord: meta?.landlord ?? null,
        adminNotes: meta?.adminNotes ?? "",
        submittedByName: meta?.submittedByName ?? "",
        awaitingLandlord:
          meta?.workflow === "pending_landlord_approval" &&
          (kind === "deposit_settlement" || kind === "checklist" || kind === "turnover"),
      });
    }
  }

  for (const vacate of vacates) {
    const tenant = tenantMap.get(vacate.tenantId);
    const { text, meta } = decodeMeta(vacate.reason);
    if (!meta && !text) continue;
    entries.push({
      ...baseEntry(),
      source: "vacate",
      id: vacate.id,
      kind: meta?.kind ?? "vacate_intent",
      workflow: meta?.workflow ?? "caretaker_submitted",
      title: `Vacate intent — ${vacate.vacateDate}`,
      detail: text,
      plotId: vacate.plotId,
      unitNumber: tenant?.unitNumber ?? "",
      tenantName: tenant?.fullName ?? "",
      createdAt: iso(vacate.createdAt),
      adminNotes: meta?.adminNotes ?? "",
      landlord: meta?.landlord ?? null,
      submittedByName: meta?.submittedByName ?? vacate.caretakerName,
      awaitingLandlord: meta?.workflow === "pending_landlord_approval",
    });
  }

  for (const remit of remits) {
    const { text, meta } = decodeMeta(remit.notes);
    if (!meta) continue;
    entries.push({
      ...baseEntry(),
      source: "remittance",
      id: remit.id,
      kind: meta.kind ?? "statement_ack",
      workflow: meta.workflow,
      title: `Statement ${remit.billingPeriod} — net KES ${Number(remit.netRemitted) || 0}`,
      detail: text,
      plotId: remit.plotId,
      createdAt: iso(remit.createdAt),
      amount: Number(remit.netRemitted) || 0,
      reference: remit.referenceCode,
      landlord: meta.landlord ?? null,
      awaitingLandlord: meta.workflow === "pending_landlord_approval",
    });
  }

  return entries
    .filter((entry) => entry.createdAt)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1))
    .slice(0, limit * 2);
}

/** Leaves only the rows a landlord can act on (their queue). */
export function landlordQueue(entries: PortalSubmissionEntry[]): PortalSubmissionEntry[] {
  return entries.filter((entry) => entry.awaitingLandlord);
}

/** Returns the compressed photo data URLs for a single submission, if any. */
export function photosOf(entry: PortalSubmissionEntry): string[] {
  return entry.photos.filter((photo) => photo.startsWith(PHOTO_PREFIX));
}
