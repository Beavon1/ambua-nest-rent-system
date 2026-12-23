/**
 * Server-side helpers for the eviction / notice-to-vacate module.
 *
 * Kept out of the route handlers so the create route, the resend route and any
 * future job all produce identical documents, identical WhatsApp payloads and
 * identical audit entries.
 */
import { and, eq, like } from "drizzle-orm";
import { db } from "@/db";
import { rentCredit } from "./payment-allocation";
import {
  agencies,
  evictionNotices,
  payments,
  plots,
  tenants,
  type EvictionNoticeRow,
} from "@/db/schema";
import { writeAuditLog } from "./audit";
import type { ActorContext } from "./rbac";
import { getCurrentPeriod } from "./format";
import {
  buildEvictionNoticeBody,
  buildEvictionTemplateParameters,
  evictionTemplateName,
  formatNoticeRef,
  nextNoticeSequence,
} from "./evictions";
import { sendWindowedWhatsApp, type WindowedWhatsAppResult } from "./whatsapp-delivery";

export type TenantRow = typeof tenants.$inferSelect;
export type PlotRow = typeof plots.$inferSelect;

export interface TenantPlotBundle {
  tenant: TenantRow;
  plot: PlotRow;
}

/** Loads a tenant with its plot, restricted to one workspace. */
export async function loadTenantAndPlot(
  tenantId: string,
  agencyId: string
): Promise<TenantPlotBundle | null> {
  const [tenant] = await db
    .select()
    .from(tenants)
    .where(and(eq(tenants.id, tenantId), eq(tenants.agencyId, agencyId)))
    .limit(1);
  if (!tenant) return null;

  const [plot] = await db
    .select()
    .from(plots)
    .where(and(eq(plots.id, tenant.plotId), eq(plots.agencyId, agencyId)))
    .limit(1);
  if (!plot) return null;

  return { tenant, plot };
}

/**
 * Outstanding rent for the current billing period, using the same formula the
 * ledger uses (rent + arrears brought forward + any active lockout penalty,
 * less payments already posted this period). This is a snapshot for evidence,
 * never a second source of truth.
 */
export async function computeRentArrears(tenant: TenantRow): Promise<number> {
  const period = getCurrentPeriod();
  const expected =
    (Number(tenant.monthlyRent) || 0) +
    Math.max(0, Number(tenant.arrearsBroughtForward) || 0) +
    (tenant.lockoutActive
      ? Math.max(0, Number(tenant.lockoutPenaltyDue) || 1000)
      : 0);

  const rows = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.tenantId, tenant.id),
        eq(payments.billingPeriod, period)
      )
    );

  const paid = rows.reduce((sum, row) => sum + rentCredit(row), 0);
  return Math.max(0, Math.round((expected - paid) * 100) / 100);
}

/**
 * Allocates the next `ANR/NTV/YYYY-NNN` reference for the workspace.
 *
 * The unique index on (agency_id, notice_ref) is the real guard: if two agents
 * create a notice at the same instant, the insert fails and the caller retries
 * with a fresh number.
 */
export async function allocateNoticeRef(
  agencyId: string,
  issueDate: string
): Promise<string> {
  const year = Number(issueDate.slice(0, 4)) || new Date().getFullYear();
  const prefix = `ANR/NTV/${year}-`;

  const rows = await db
    .select({ noticeRef: evictionNotices.noticeRef })
    .from(evictionNotices)
    .where(
      and(
        eq(evictionNotices.agencyId, agencyId),
        like(evictionNotices.noticeRef, `${prefix}%`)
      )
    );

  const sequence = nextNoticeSequence(
    rows.map((row) => row.noticeRef),
    year
  );
  return formatNoticeRef(year, sequence);
}

export function isUniqueViolation(error: unknown): boolean {
  const candidate = error as { code?: string; cause?: { code?: string } };
  return (
    candidate?.code === "23505" ||
    candidate?.cause?.code === "23505"
  );
}

/** Workspace letterhead details used in the notice footer. */
export async function loadAgencyLetterhead(agencyId: string): Promise<{
  agencyName: string;
  agencyDisplayName: string;
  managingAgentName: string;
  agentPhone: string;
  paybillNumber: string;
}> {
  const [agency] = await db
    .select()
    .from(agencies)
    .where(eq(agencies.id, agencyId))
    .limit(1);

  const agencyName = agency?.name?.trim() || "";
  const agencyDisplayName = agency?.displayName?.trim() || "";
  const managingAgentName = agency?.agentSignatureName?.trim() || "";
  const agentPhone = agency?.phone?.trim() || agency?.secondaryPhone?.trim() || "";
  const paybillNumber = agency?.paybillNumber?.trim() || "";
  return {
    agencyName,
    agencyDisplayName,
    managingAgentName,
    agentPhone,
    paybillNumber,
  };
}

export interface NoticeDeliveryOutcome {
  delivery: WindowedWhatsAppResult;
  body: string;
  notice: EvictionNoticeRow;
}

/**
 * Sends the notice through the 24-hour-window engine (text inside the window,
 * `tenancy_breach_notice` template outside it), records the WhatsApp message id
 * on the notice and audits the dispatch.
 */
export async function deliverEvictionNotice(params: {
  notice: EvictionNoticeRow;
  tenant: TenantRow;
  plot: PlotRow;
  actor: ActorContext;
  resend?: boolean;
}): Promise<NoticeDeliveryOutcome> {
  const { notice, tenant, plot, actor } = params;
  const letterhead = await loadAgencyLetterhead(notice.agencyId);

  const body =
    (notice.noticeBody ?? "").trim() ||
    buildEvictionNoticeBody({
      noticeRef: notice.noticeRef,
      tenantName: tenant.fullName,
      unitNumber: notice.unitNumber || tenant.unitNumber,
      plotName: plot.name,
      breachCategory: notice.breachCategory,
      breachDetails: notice.breachDetails,
      noticeDays: notice.noticeDays,
      issueDate: notice.issueDate,
      vacateDate: notice.vacateDate,
      rentArrears: Number(notice.arrearsSnapshot) || 0,
      waterArrears: Number(notice.waterArrearsSnapshot) || 0,
      agencyName: letterhead.agencyName,
      agencyDisplayName: letterhead.agencyDisplayName,
      managingAgentName: letterhead.managingAgentName,
      agentPhone: letterhead.agentPhone,
    });

  const delivery = await sendWindowedWhatsApp({
    agencyId: notice.agencyId,
    to: tenant.phone,
    body,
    template: {
      name: evictionTemplateName(),
      language: "en",
      parameters: buildEvictionTemplateParameters({
        tenantName: tenant.fullName,
        unitNumber: notice.unitNumber || tenant.unitNumber,
        plotName: plot.name,
        breachCategory: notice.breachCategory,
        noticeDays: notice.noticeDays,
        vacateDate: notice.vacateDate,
      }),
    },
    relatedType: "notice",
    relatedId: notice.id,
  });

  const reached = delivery.status !== "failed";
  const [updated] = await db
    .update(evictionNotices)
    .set({
      noticeBody: body,
      deliveryChannel: "whatsapp",
      whatsappMessageId: delivery.waMessageId || notice.whatsappMessageId,
      status: reached ? "sent" : notice.status,
      sentAt: reached ? new Date() : notice.sentAt,
      updatedAt: new Date(),
    })
    .where(eq(evictionNotices.id, notice.id))
    .returning();

  await writeAuditLog({
    agencyId: notice.agencyId,
    actor,
    action: params.resend ? "eviction_notice_resent" : "eviction_notice_sent",
    entityType: "eviction_notice",
    entityId: notice.id,
    summary: `${params.resend ? "Resent" : "Issued"} notice ${notice.noticeRef} to ${tenant.fullName} (Unit ${notice.unitNumber || tenant.unitNumber}) via WhatsApp ${delivery.channel}`,
    before: params.resend ? { whatsappMessageId: notice.whatsappMessageId } : undefined,
    after: {
      noticeRef: notice.noticeRef,
      channel: delivery.channel,
      fallbackReason: delivery.fallbackReason,
      status: updated?.status ?? notice.status,
      vacateDate: notice.vacateDate,
    },
    metadata: {
      tenantId: tenant.id,
      plotId: plot.id,
      breachCategory: notice.breachCategory,
      noticeDays: notice.noticeDays,
      deliveryStatus: delivery.status,
      templateName: delivery.templateName,
      error: delivery.error,
    },
  });

  return { delivery, body, notice: updated ?? notice };
}
