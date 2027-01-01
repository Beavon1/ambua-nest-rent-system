import crypto from "crypto";
import { db } from "@/db";
import {
  agencies,
  payments,
  plots,
  tenantMessages,
  tenants,
} from "@/db/schema";
import { and, eq } from "drizzle-orm";
import {
  buildWhatsAppLink,
  formatDateTimeKE,
  formatKES,
  formatPeriodLabel,
  formatShortDate,
  generateReceiptNumber,
  toWhatsAppPhone,
} from "./format";
import type { WhatsAppReceiptStatus } from "./types";
import { writeAuditLog } from "./audit";
import { chargeLabel, rentCredit, waterCredit } from "./payment-allocation";
import { netWater } from "./water-balance";
import { recordWhatsAppMessage } from "./whatsapp-log";
import { resolveWhatsAppConfig } from "./whatsapp-connection";
import { describeGraphFailure } from "./whatsapp-send";

export interface WhatsAppReceiptFormatInput {
  agencyName: string;
  agencyDisplayName?: string;
  agencyPhone?: string;
  currency?: string;
  accountPrefix?: string;
  thankYouNote?: string;
  paymentId: string;
  paymentDate: string;
  loggedAt: string;
  billingPeriod: string;
  amount: number;
  /** What the money was for ("Rent", "Security Deposit", …). */
  chargeLabel?: string;
  mpesaCode?: string;
  paymentMethod: string;
  plotName: string;
  unitNumber: string;
  tenantName: string;
  remainingBalance: number;
  creditBalance?: number;
  /** Signed water balance after this payment (negative = water credit). */
  waterBalance?: number;
  /** Signed combined rent + water balance (negative = overall credit). */
  combinedBalance?: number;
}

export function buildFormattedWhatsAppReceiptText(
  input: WhatsAppReceiptFormatInput
): string {
  const currency = input.currency || "KES";
  const receiptNo = generateReceiptNumber(
    input.paymentId,
    input.paymentDate,
    input.accountPrefix || "ANR"
  );
  /**
   * The receipt must be branded by the agency that issued it. An empty name is
   * left as the neutral "this agency" — never substituted with the platform's
   * own trading name, which would put Ambua Nest Realty on another company's
   * receipt.
   */
  const agencyName = (input.agencyName || "").trim() || "This agency";
  const brand = input.agencyDisplayName
    ? `${agencyName} (${input.agencyDisplayName})`
    : agencyName;

  const balanceLine =
    (input.creditBalance ?? 0) > 0
      ? `Rent Credit Balance: CR ${formatKES(input.creditBalance ?? 0, currency)}`
      : `Rent Balance: ${formatKES(Math.max(0, input.remainingBalance), currency)}`;
  const signedLine = (label: string, value: number) =>
    value < 0
      ? `${label}: CR ${formatKES(Math.abs(value), currency)}`
      : `${label}: ${formatKES(value, currency)}`;
  const waterLine =
    input.waterBalance !== undefined
      ? `\n${signedLine("Water Balance", input.waterBalance)}`
      : "";
  const combinedLine =
    input.combinedBalance !== undefined
      ? `\n${signedLine("Combined Total Payable", input.combinedBalance)}`
      : "";
  const isWaterReceipt =
    input.chargeLabel != null && input.chargeLabel.toLowerCase().includes("water");

  return `*${isWaterReceipt ? "OFFICIAL WATER BILL RECEIPT" : "OFFICIAL RENT RECEIPT"} — ${brand.toUpperCase()}*
Receipt No: *${receiptNo}*
Tenant: *${input.tenantName}*
Property & Unit: *${input.plotName} — Unit ${input.unitNumber}*
Rent Period: *${formatPeriodLabel(input.billingPeriod)}*

${input.chargeLabel && input.chargeLabel !== "Rent" ? `Payment For: *${input.chargeLabel}*\n` : ""}Amount Paid: *${formatKES(input.amount, currency)}*
Payment Channel: *${input.paymentMethod}${input.mpesaCode ? ` · Ref: ${input.mpesaCode}` : ""}*
Date of Payment: *${formatShortDate(input.paymentDate)}*
Date Logged to System: *${formatDateTimeKE(input.loggedAt)}*
${balanceLine}${waterLine}${combinedLine}

${input.thankYouNote || "Thank you for your timely rent payment!"}
— ${brand}${input.agencyPhone ? ` | Tel: ${input.agencyPhone}` : ""}`;
}

/**
 * Legacy audit helper — delegates to the shared writer in `lib/audit.ts` so
 * portal scope, before/after snapshots and IP hashing are applied uniformly.
 */
export async function logAuditEntry(entry: {
  agencyId: string;
  actorRole?: string;
  actorName?: string;
  actorPortal?: string;
  actorScope?: string;
  action: string;
  entityType: string;
  entityId?: string;
  summary: string;
  before?: unknown;
  after?: unknown;
  metadata?: Record<string, unknown>;
}): Promise<void> {
  await writeAuditLog({
    agencyId: entry.agencyId,
    actorRole: entry.actorRole,
    actorName: entry.actorName,
    actorPortal: entry.actorPortal,
    actorScope: entry.actorScope,
    action: entry.action,
    entityType: entry.entityType,
    entityId: entry.entityId,
    summary: entry.summary,
    before: entry.before,
    after: entry.after,
    metadata: entry.metadata,
  });
}

export interface DispatchWhatsAppReceiptResult {
  status: WhatsAppReceiptStatus;
  sentAt: string;
  error: string;
  messageId: string;
  receiptText: string;
  waLink: string;
  cloudConfigured: boolean;
}

/**
 * Triggers automated WhatsApp receipt delivery for a payment:
 * - If the payment's agency has a resolved WhatsApp connection, sends directly
 *   via Meta WhatsApp Business Cloud API with that agency's own credentials.
 * - Otherwise marks status as "manual_ready" with formatted receipt & wa.me link.
 * - If mode === "manual_sent", marks status as "sent" after user launches wa.me.
 * - Always persists delivery status on payments, logs message, and records audit trail.
 */
export async function dispatchWhatsAppReceipt(options: {
  paymentId: string;
  mode?: "auto" | "cloud" | "manual_sent";
  actorRole?: string;
  actorName?: string;
}): Promise<DispatchWhatsAppReceiptResult> {
  const mode = options.mode ?? "auto";

  const [payment] = await db
    .select()
    .from(payments)
    .where(eq(payments.id, options.paymentId))
    .limit(1);

  if (!payment) {
    throw new Error("Payment not found");
  }

  const [tenant] = await db
    .select()
    .from(tenants)
    .where(eq(tenants.id, payment.tenantId))
    .limit(1);

  const [plot] = await db
    .select()
    .from(plots)
    .where(eq(plots.id, payment.plotId))
    .limit(1);

  // The payment and plot both carry their workspace. Never use the first
  // agency in the table as a credential/branding fallback: an external
  // agency's receipt must resolve only its own WhatsApp connection.
  const agencyId = plot?.agencyId || payment.agencyId || tenant?.agencyId || "";
  const [agency] = agencyId
    ? await db
        .select()
        .from(agencies)
        .where(eq(agencies.id, agencyId))
        .limit(1)
    : [];

  const periodPayments = await db
    .select()
    .from(payments)
    .where(
      and(
        eq(payments.tenantId, payment.tenantId),
        eq(payments.billingPeriod, payment.billingPeriod)
      )
    );

  const expected =
    (Number(tenant?.monthlyRent) || 0) +
    Math.max(0, Number(tenant?.arrearsBroughtForward) || 0) +
    (tenant?.lockoutActive ? Math.max(0, Number(tenant?.lockoutPenaltyDue) || 0) : 0);
  const totalPaid = periodPayments.reduce((sum, p) => sum + rentCredit(p), 0);
  const remainingBalance = Math.max(0, expected - totalPaid);
  const creditBalance = totalPaid > expected ? totalPaid - expected : 0;

  // Water balance is account-wide (all periods), shown separately from rent.
  const allTenantPayments = await db
    .select()
    .from(payments)
    .where(eq(payments.tenantId, payment.tenantId));
  const waterNet = tenant
    ? netWater(
        tenant,
        allTenantPayments.reduce((sum, p) => sum + waterCredit(p), 0)
      )
    : { due: 0, credit: 0 };
  const round2 = (value: number) => Math.round(value * 100) / 100;
  const waterBalance = round2(waterNet.due - waterNet.credit);
  const combinedBalance = round2(remainingBalance - creditBalance + waterBalance);

  const receiptText = buildFormattedWhatsAppReceiptText({
    agencyName: agency?.name || "",
    agencyDisplayName: agency?.displayName || agency?.name || "",
    agencyPhone: agency?.phone || "",
    currency: agency?.currency || "KES",
    accountPrefix: agency?.accountPrefix || "",
    thankYouNote: agency?.receiptThankYouNote || "",
    paymentId: payment.id,
    paymentDate: payment.paymentDate,
    loggedAt: payment.createdAt.toISOString(),
    billingPeriod: payment.billingPeriod,
    amount: Number(payment.amount) || 0,
    chargeLabel: chargeLabel(payment),
    mpesaCode: payment.mpesaCode,
    paymentMethod: payment.paymentMethod,
    plotName: plot?.name || "Managed Plot",
    unitNumber: tenant?.unitNumber || "Unit",
    tenantName: tenant?.fullName || "Tenant",
    remainingBalance,
    creditBalance,
    waterBalance,
    combinedBalance,
  });

  const tenantPhone = tenant?.phone || "";
  const waPhone = toWhatsAppPhone(tenantPhone);
  const waLink = buildWhatsAppLink(tenantPhone, receiptText);

  /**
   * Resolve credentials for THIS payment's agency. The resolver decrypts the
   * agency channel/legacy token (or permits deployment credentials only for the
   * platform owner's own workspace); raw deployment tokens are never read here.
   */
  const cloud = await resolveWhatsAppConfig(agencyId);
  const accessToken = cloud.accessToken;
  const phoneNumberId = cloud.phoneNumberId;
  const apiVersion = cloud.apiVersion;
  const cloudConfigured = cloud.configured;

  const nowIso = new Date().toISOString();
  let status: WhatsAppReceiptStatus = "manual_ready";
  let sentAt = "";
  let errorMsg = "";
  let messageId = "";

  if (mode === "manual_sent") {
    status = "sent";
    sentAt = nowIso;
    messageId = `wa-manual-${Date.now()}`;
  } else if (!waPhone) {
    status = "failed";
    errorMsg = "Tenant has no valid WhatsApp phone number on file.";
  } else if (mode === "auto" && agency && agency.whatsappAutoSend === false) {
    status = "manual_ready";
    errorMsg = "Auto-send paused in Settings — ready for one-click WhatsApp send.";
  } else if (cloudConfigured) {
    try {
      const response = await fetch(
        `https://graph.facebook.com/${apiVersion}/${phoneNumberId}/messages`,
        {
          method: "POST",
          headers: {
            Authorization: `Bearer ${accessToken}`,
            "Content-Type": "application/json",
          },
          body: JSON.stringify({
            messaging_product: "whatsapp",
            recipient_type: "individual",
            to: waPhone,
            type: "text",
            text: {
              preview_url: false,
              body: receiptText,
            },
          }),
        }
      );

      const json = (await response.json().catch(() => ({}))) as {
        messages?: Array<{ id?: string }>;
        error?: {
          message?: string;
          code?: number;
          error_subcode?: number;
          fbtrace_id?: string;
        };
      };

      if (response.ok) {
        status = "sent";
        sentAt = nowIso;
        messageId = json.messages?.[0]?.id || `wa-cloud-${Date.now()}`;
      } else {
        status = "failed";
        // HTTP status + Meta code + fbtrace_id, same shape as every other
        // Graph failure in the codebase.
        const failure = describeGraphFailure({
          context: "WhatsApp receipt",
          httpStatus: response.status,
          json,
          to: waPhone,
        });
        errorMsg = failure.error;
      }
    } catch (err) {
      status = "failed";
      errorMsg =
        err instanceof Error
          ? err.message
          : "Network error calling WhatsApp Business Cloud API.";
    }
  } else {
    status = "manual_ready";
    errorMsg =
      cloud.reason ||
      "This agency has not connected WhatsApp — one-click wa.me receipt ready.";
  }

  // Delivery log entry (queued/sent/delivered/read is advanced by the webhook).
  if (plot && tenant) {
    await recordWhatsAppMessage({
      agencyId: plot.agencyId,
      direction: "outbound",
      waMessageId: messageId,
      relatedType: "payment",
      relatedId: payment.id,
      recipientPhone: waPhone || tenantPhone,
      templateName: "rent_receipt",
      bodyPreview: receiptText,
      status:
        status === "sent"
          ? "sent"
          : status === "failed"
          ? "failed"
          : "queued",
      error: status === "sent" ? "" : errorMsg,
      provider: mode === "manual_sent" ? "manual" : cloudConfigured ? "cloud" : "manual",
    }).catch(() => undefined);
  }

  await db
    .update(payments)
    .set({
      whatsappReceiptStatus: status,
      whatsappReceiptSentAt: sentAt,
      whatsappReceiptError: errorMsg,
      whatsappReceiptMessageId: messageId,
      updatedAt: new Date(),
    })
    .where(eq(payments.id, payment.id));

  // Log in tenant_messages when delivered or manually dispatched
  if (status === "sent" && tenant && plot) {
    await db.insert(tenantMessages).values({
      id: `msg-rcpt-${crypto.randomUUID().slice(0, 10)}`,
      plotId: plot.id,
      tenantId: tenant.id,
      messageType: "thank_you",
      channel: "whatsapp",
      billingPeriod: payment.billingPeriod,
      subject: `WhatsApp ${chargeLabel(payment)} Receipt — ${payment.mpesaCode || formatKES(payment.amount)}`,
      body: receiptText,
      recipientPhone: tenant.phone,
    });
  }

  // Always log in audit_logs trail
  if (plot) {
    await logAuditEntry({
      agencyId: plot.agencyId,
      actorRole: options.actorRole || "admin",
      actorName: options.actorName || "Receipt Engine",
      action:
        status === "sent"
          ? "whatsapp_receipt_sent"
          : status === "failed"
          ? "whatsapp_receipt_failed"
          : "whatsapp_receipt_ready",
      entityType: "payment",
      entityId: payment.id,
      summary: `WhatsApp receipt for ${tenant?.fullName ?? "Tenant"} (${plot.name} ${tenant?.unitNumber ?? ""}, ${formatKES(payment.amount)}): ${status.toUpperCase()}${errorMsg && status !== "sent" ? ` — ${errorMsg}` : ""}`,
      metadata: {
        status,
        mode,
        cloudConfigured,
        mpesaCode: payment.mpesaCode,
        messageId,
      },
    });
  }

  return {
    status,
    sentAt,
    error: errorMsg,
    messageId,
    receiptText,
    waLink,
    cloudConfigured,
  };
}
