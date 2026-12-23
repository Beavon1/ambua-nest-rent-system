/**
 * Tenant portal link: issue it, deliver it on WhatsApp, remember the outcome.
 *
 * The outcome lives on the link row and always describes the *current* token,
 * so rotating a link resets it. A send first claims the row (`sending`), which
 * is what stops a double click, a parallel bulk run or an onboarding send from
 * messaging the same tenant twice.
 */
import crypto from "crypto";
import { and, desc, eq, inArray, or, sql } from "drizzle-orm";
import { db } from "@/db";
import { agencies, plots, portalAccessLinks, tenants } from "@/db/schema";
import type { ActorContext } from "./rbac";
import { writeAuditLog } from "./audit";
import { formatKES } from "./format";
import { normalizeKenyanPhone, phoneForStorage } from "./phone";
import {
  TENANT_PERMISSIONS,
  newPortalToken,
  portalLinkUrl,
  tenantWelcomeMessage,
} from "./portal-links";
import { sendWindowedWhatsApp } from "./whatsapp-delivery";

export type PortalLinkRow = typeof portalAccessLinks.$inferSelect;
type TenantRow = typeof tenants.$inferSelect;

export type PortalDeliveryStatus = "" | "sending" | "sent" | "failed" | "skipped_no_phone";

/** A claim older than this belongs to a request that died mid-send. */
const STALE_CLAIM_MS = 5 * 60 * 1000;

/** Approved Utility template used outside the 24-hour window. */
export function tenantWelcomeTemplateName(): string {
  return process.env.WHATSAPP_TEMPLATE_TENANT_PORTAL?.trim() || "tenant_portal_welcome";
}

/** Tenants whose portal link actually opens. */
export function canHavePortalLink(status: string): boolean {
  return status === "active" || status === "notice";
}

export interface PortalDeliveryResult {
  linkId: string;
  url: string;
  status: PortalDeliveryStatus;
  /** Nothing was sent because this token was already delivered (or is sending). */
  alreadySent: boolean;
  error: string;
  /** wa.me link with the message pre-filled, for a manual send. */
  manualLink: string;
}

/** The tenant's usable link, created on first use. Safe under concurrency. */
export async function ensureTenantPortalLink(
  tenant: Pick<TenantRow, "id" | "agencyId" | "plotId" | "fullName" | "phone">,
  createdBy: string
): Promise<{ link: PortalLinkRow; created: boolean }> {
  return db.transaction(async (tx) => {
    await tx
      .select({ id: tenants.id })
      .from(tenants)
      .where(eq(tenants.id, tenant.id))
      .for("update");
    const [existing] = await tx
      .select()
      .from(portalAccessLinks)
      .where(
        and(
          eq(portalAccessLinks.agencyId, tenant.agencyId),
          eq(portalAccessLinks.role, "tenant"),
          eq(portalAccessLinks.tenantId, tenant.id),
          eq(portalAccessLinks.isActive, true),
          eq(portalAccessLinks.revokedAt, ""),
          sql`${portalAccessLinks.token} <> ''`
        )
      )
      .orderBy(desc(portalAccessLinks.createdAt))
      .limit(1);
    if (existing) return { link: existing, created: false };

    const { token, tokenHash } = newPortalToken();
    const [link] = await tx
      .insert(portalAccessLinks)
      .values({
        id: `plk-${crypto.randomUUID().slice(0, 12)}`,
        agencyId: tenant.agencyId,
        tokenHash,
        token,
        role: "tenant",
        recipientName: tenant.fullName,
        recipientPhone: phoneForStorage(tenant.phone),
        plotId: tenant.plotId,
        tenantId: tenant.id,
        plotIdsJson: "[]",
        permissionsJson: JSON.stringify(TENANT_PERMISSIONS),
        isActive: true,
        accessCount: 0,
        createdBy,
      })
      .returning();
    return { link, created: true };
  });
}

/**
 * Sends a link's current token to its tenant. `force` (the Resend button) sends
 * again even when it was delivered before; otherwise a delivered token is left
 * alone. Never throws: failures are recorded and returned.
 */
export async function deliverTenantPortalLink(input: {
  linkId: string;
  agencyId: string;
  baseUrl: string;
  actor: ActorContext;
  force?: boolean;
}): Promise<PortalDeliveryResult> {
  const [row] = await db
    .select({
      link: portalAccessLinks,
      tenant: tenants,
      plotName: plots.name,
      agencyName: agencies.name,
      currency: agencies.currency,
    })
    .from(portalAccessLinks)
    .innerJoin(tenants, eq(tenants.id, portalAccessLinks.tenantId))
    .innerJoin(plots, eq(plots.id, tenants.plotId))
    .innerJoin(agencies, eq(agencies.id, portalAccessLinks.agencyId))
    .where(
      and(
        eq(portalAccessLinks.id, input.linkId),
        eq(portalAccessLinks.agencyId, input.agencyId),
        eq(plots.agencyId, input.agencyId),
        eq(portalAccessLinks.role, "tenant")
      )
    )
    .limit(1);

  const result: PortalDeliveryResult = {
    linkId: input.linkId,
    url: "",
    status: "failed",
    alreadySent: false,
    error: "",
    manualLink: "",
  };
  if (!row || !row.link.token || !row.link.isActive || row.link.revokedAt) {
    return { ...result, error: "This portal link is revoked. Re-issue it first." };
  }
  if (!canHavePortalLink(row.tenant.status)) {
    return { ...result, error: "Portal links only work for active tenants." };
  }

  const { link, tenant } = row;
  result.url = portalLinkUrl(input.baseUrl, "tenant", link.token);
  const phone = normalizeKenyanPhone(tenant.phone);
  const now = new Date();

  // Atomic claim — exactly one caller gets to send.
  const freshClaim = and(
    eq(portalAccessLinks.deliveryStatus, "sending"),
    sql`${portalAccessLinks.deliveryAt} > ${new Date(now.getTime() - STALE_CLAIM_MS)}`
  );
  const blocked = input.force
    ? freshClaim
    : or(eq(portalAccessLinks.deliveryStatus, "sent"), freshClaim);
  const [claimed] = await db
    .update(portalAccessLinks)
    .set({
      deliveryStatus: phone ? "sending" : "skipped_no_phone",
      deliveryError: phone ? "" : "No valid Kenyan phone number on the tenant record.",
      deliveryPhone: phone ? `+${phone}` : "",
      deliveryChannel: "",
      deliveryMessageId: "",
      deliveryAt: now,
      ...(phone ? { recipientPhone: `+${phone}` } : {}),
    })
    .where(
      and(
        eq(portalAccessLinks.id, link.id),
        eq(portalAccessLinks.tokenHash, link.tokenHash),
        sql`COALESCE(NOT (${blocked}), TRUE)`
      )
    )
    .returning();
  if (!claimed) {
    return {
      ...result,
      status: link.deliveryStatus === "sent" ? "sent" : "sending",
      alreadySent: true,
    };
  }
  if (!phone) {
    return {
      ...result,
      status: "skipped_no_phone",
      error: "No valid Kenyan phone number on the tenant record.",
    };
  }

  const rent = formatKES(Number(tenant.monthlyRent) || 0, row.currency || "KES");
  const body = tenantWelcomeMessage({
    tenantName: tenant.fullName,
    agencyName: row.agencyName,
    plotName: row.plotName,
    unitNumber: tenant.unitNumber,
    monthlyRent: rent,
    url: result.url,
  });
  result.manualLink = `https://wa.me/${phone}?text=${encodeURIComponent(body)}`;

  let channel = "";
  let messageId = "";
  try {
    const sent = await sendWindowedWhatsApp({
      agencyId: input.agencyId,
      to: phone,
      body,
      template: {
        name: tenantWelcomeTemplateName(),
        language: "en",
        parameters: [tenant.fullName, row.plotName, tenant.unitNumber, rent, result.url],
      },
      relatedType: "portal_link",
      relatedId: link.id,
    });
    channel = sent.channel;
    messageId = sent.waMessageId;
    if (sent.status === "sent") {
      result.status = "sent";
    } else {
      result.error =
        sent.error ||
        "WhatsApp is not connected for this agency. Send the message manually instead.";
    }
  } catch (error) {
    result.error = error instanceof Error ? error.message : "WhatsApp send failed.";
  }

  await db
    .update(portalAccessLinks)
    .set({
      deliveryStatus: result.status,
      deliveryError: result.error.slice(0, 400),
      deliveryChannel: channel,
      deliveryMessageId: messageId,
      deliveryAt: new Date(),
    })
    // A rotation while we were sending owns the row now: leave it alone.
    .where(
      and(eq(portalAccessLinks.id, link.id), eq(portalAccessLinks.tokenHash, link.tokenHash))
    );

  await writeAuditLog({
    agencyId: input.agencyId,
    actor: input.actor,
    action: result.status === "sent" ? "portal_link.delivered" : "portal_link.delivery_failed",
    entityType: "portal_access_link",
    entityId: link.id,
    summary:
      result.status === "sent"
        ? `Portal link sent to ${tenant.fullName} (${row.plotName} Unit ${tenant.unitNumber}) on WhatsApp`
        : `Portal link to ${tenant.fullName} (${row.plotName} Unit ${tenant.unitNumber}) was not delivered: ${result.error}`,
    metadata: { tenantId: tenant.id, channel, resend: Boolean(input.force) },
  });
  return result;
}

/** Issue + deliver in one step (onboarding, bulk). Never throws. */
export async function issueAndDeliverTenantLink(input: {
  tenant: TenantRow;
  baseUrl: string;
  actor: ActorContext;
  force?: boolean;
}): Promise<PortalDeliveryResult> {
  try {
    const { link, created } = await ensureTenantPortalLink(
      input.tenant,
      input.actor.actorName || "Agency Admin"
    );
    if (created) {
      await writeAuditLog({
        agencyId: input.tenant.agencyId,
        actor: input.actor,
        action: "portal_link.create",
        entityType: "portal_access_link",
        entityId: link.id,
        summary: `Tenant link created for ${input.tenant.fullName} (Unit ${input.tenant.unitNumber})`,
        after: { role: "tenant", tenantId: input.tenant.id },
      });
    }
    return await deliverTenantPortalLink({
      linkId: link.id,
      agencyId: input.tenant.agencyId,
      baseUrl: input.baseUrl,
      actor: input.actor,
      force: input.force,
    });
  } catch (error) {
    console.error("[portal-link-delivery] Could not deliver tenant link:", error);
    return {
      linkId: "",
      url: "",
      status: "failed",
      alreadySent: false,
      error: "The portal link could not be sent. Use Resend Link on the tenant.",
      manualLink: "",
    };
  }
}

/** Kills every link of a tenancy, so a former occupant's link never reopens. */
export async function revokeTenantLinks(agencyId: string, tenantId: string): Promise<void> {
  await db
    .update(portalAccessLinks)
    .set({ isActive: false, revokedAt: new Date().toISOString(), token: "" })
    .where(
      and(
        eq(portalAccessLinks.agencyId, agencyId),
        eq(portalAccessLinks.role, "tenant"),
        eq(portalAccessLinks.tenantId, tenantId),
        eq(portalAccessLinks.isActive, true)
      )
    );
}

/** Meta reported a delivery failure after accepting the message. */
export async function markPortalLinkUndelivered(
  agencyId: string,
  waMessageId: string,
  error: string
): Promise<void> {
  if (!waMessageId) return;
  await db
    .update(portalAccessLinks)
    .set({
      deliveryStatus: "failed",
      deliveryError: (error || "WhatsApp could not deliver the message.").slice(0, 400),
    })
    .where(
      and(
        eq(portalAccessLinks.agencyId, agencyId),
        eq(portalAccessLinks.deliveryMessageId, waMessageId)
      )
    );
}

export interface BulkDeliverySummary {
  sent: number;
  failed: number;
  noPhone: number;
  revoked: number;
  /** Tenants still to process in this run. */
  remaining: number;
  /** Echo back on the next call: nobody is tried twice in one run. */
  runStartedAt: string;
  failures: Array<{ name: string; unit: string; reason: string }>;
}

/** One batch of "send to every active tenant who has not received a link". */
export async function deliverToUnnotifiedTenants(input: {
  agencyId: string;
  plotIds: string[];
  baseUrl: string;
  actor: ActorContext;
  runStartedAt: Date;
  limit?: number;
}): Promise<BulkDeliverySummary> {
  const summary: BulkDeliverySummary = {
    sent: 0,
    failed: 0,
    noPhone: 0,
    revoked: 0,
    remaining: 0,
    runStartedAt: input.runStartedAt.toISOString(),
    failures: [],
  };
  if (input.plotIds.length === 0) return summary;

  const [roster, links] = await Promise.all([
    db
      .select()
      .from(tenants)
      .where(and(eq(tenants.status, "active"), inArray(tenants.plotId, input.plotIds)))
      .orderBy(tenants.createdAt, tenants.id),
    db
      .select()
      .from(portalAccessLinks)
      .where(
        and(eq(portalAccessLinks.agencyId, input.agencyId), eq(portalAccessLinks.role, "tenant"))
      )
      .orderBy(portalAccessLinks.createdAt),
  ]);

  const linksByTenant = new Map<string, PortalLinkRow[]>();
  for (const link of links) {
    linksByTenant.set(link.tenantId, [...(linksByTenant.get(link.tenantId) ?? []), link]);
  }

  const pending: TenantRow[] = [];
  for (const tenant of roster) {
    const own = linksByTenant.get(tenant.id) ?? [];
    const live = own.filter((link) => link.isActive && !link.revokedAt && link.token);
    // An admin switched this tenant's access off on purpose: do not re-open it.
    if (own.length > 0 && live.length === 0) {
      summary.revoked += 1;
      continue;
    }
    if (live.some((link) => link.deliveryStatus === "sent")) continue;
    if (live.some((link) => link.deliveryAt && link.deliveryAt >= input.runStartedAt)) continue;
    pending.push(tenant);
  }

  const batch = pending.slice(0, input.limit ?? 20);
  summary.remaining = pending.length - batch.length;
  for (let index = 0; index < batch.length; index += 5) {
    const results = await Promise.all(
      batch.slice(index, index + 5).map(async (tenant) => ({
        tenant,
        delivery: await issueAndDeliverTenantLink({
          tenant,
          baseUrl: input.baseUrl,
          actor: input.actor,
        }),
      }))
    );
    for (const { tenant, delivery } of results) {
      if (delivery.alreadySent) continue;
      if (delivery.status === "sent") summary.sent += 1;
      else if (delivery.status === "skipped_no_phone") summary.noPhone += 1;
      else {
        summary.failed += 1;
        summary.failures.push({
          name: tenant.fullName,
          unit: tenant.unitNumber,
          reason: delivery.error,
        });
      }
    }
  }
  return summary;
}
