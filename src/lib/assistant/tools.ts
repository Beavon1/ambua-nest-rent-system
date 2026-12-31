import type { FunctionDeclaration } from "@google/genai";
import { formatKES } from "@/lib/format";
import { getWorkspacePayload } from "@/lib/workspace-server";
import { dispatchWhatsAppReceipt } from "@/lib/whatsapp-receipt";
import {
  sendWhatsAppText,
  type SendWhatsAppTextResult,
} from "@/lib/whatsapp-send";
import type { WorkspacePayload } from "@/lib/types";
import type { WorkspaceScopeOptions } from "@/lib/workspace-server";
import {
  canSeeAgencyPortfolio,
  samePhone,
  type AssistantIdentity,
} from "./identity";
import type { AssistantBranding } from "./branding";
import {
  classifyAgentReportDelivery,
  resolveAgentReportDestination,
} from "./agent-report";
import {
  buildAgentPortfolioReport,
  buildLandlordReport,
  buildTenantInvoiceReport,
  findTenantInPayload,
  renderAgentReport,
  renderLandlordReport,
  renderTenantReport,
} from "./reports";

/**
 * Gemini function-calling tools for the Ambua Nest desk.
 *
 * SECURITY RULES (non-negotiable — see `identity.ts`):
 *
 *   1. No declaration exposes `agency_id`, `workspace_id`, `role`, `tenant_id`
 *      or a destination phone number. Those are taken from the verified
 *      identity only, so a prompt injection has nothing to overwrite.
 *   2. `buildToolDeclarations` withholds tools the caller cannot use, rather
 *      than trusting the executor to refuse afterwards. An unverified visitor
 *      receives no financial tool at all.
 *   3. Every executor re-checks its role gate. The declaration filter is the
 *      first line, this is the second.
 *   4. Reads go through `getWorkspacePayload`, the same loader the dashboard
 *      and portals use, so tenant/landlord/workspace scoping cannot drift.
 */

export const TOOL_NAMES = [
  "lookup_tenant_invoice",
  "send_tenant_receipt_whatsapp",
  "lookup_landlord_report",
  "send_landlord_report_whatsapp",
  "lookup_agent_portfolio_report",
  "send_agent_report_whatsapp",
] as const;

export type ToolName = (typeof TOOL_NAMES)[number];

export interface ToolExecution {
  /** Structured payload returned to Gemini (never raw DB rows). */
  data: Record<string, unknown>;
  /** Set when a message was dispatched, for the audit trail. */
  delivery?: { to: string; status: string; error: string };
  /** Human-readable one-liner appended to logs. */
  summary: string;
}

/** Tools each role may call. Guests get nothing financial. */
function allowedTools(identity: AssistantIdentity): Set<ToolName> {
  const allowed = new Set<ToolName>();
  if (!identity.verified) return allowed;

  switch (identity.role) {
    case "tenant":
      allowed.add("lookup_tenant_invoice");
      allowed.add("send_tenant_receipt_whatsapp");
      break;
    case "landlord":
      allowed.add("lookup_landlord_report");
      allowed.add("send_landlord_report_whatsapp");
      break;
    case "admin":
      allowed.add("lookup_tenant_invoice");
      allowed.add("send_tenant_receipt_whatsapp");
      allowed.add("lookup_landlord_report");
      allowed.add("send_landlord_report_whatsapp");
      // Portfolio + payout figures stay with owners/managers. A field agent is
      // `role: admin` but must not see commission or agency-wide totals.
      if (canSeeAgencyPortfolio(identity)) {
        allowed.add("lookup_agent_portfolio_report");
        allowed.add("send_agent_report_whatsapp");
      }
      break;
    default:
      break;
  }
  return allowed;
}

const noArgs = {
  type: "object",
  properties: {},
  additionalProperties: false,
} as const;

const DECLARATIONS: Record<ToolName, FunctionDeclaration> = {
  lookup_tenant_invoice: {
    name: "lookup_tenant_invoice",
    description:
      "Look up a tenant's live rent invoice: plot and unit, monthly rent, current water bill, total invoiced this period, M-Pesa payments recorded, outstanding balance/arrears, and the receipt and portal links. Use whenever a tenant asks about their balance, invoice, statement, what they owe, or their payments.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        tenant_phone: {
          type: "string",
          description:
            "Optional. Phone of the tenant to look up, e.g. 0712345678. Only used by agency staff or a landlord querying their own tenant. Tenants must omit this - their own record is used automatically.",
        },
      },
      additionalProperties: false,
    },
  },
  send_tenant_receipt_whatsapp: {
    name: "send_tenant_receipt_whatsapp",
    description:
      "Send the official stamped rent receipt/invoice to the tenant's registered WhatsApp number. Use when the tenant or staff member explicitly asks for the receipt or invoice to be sent. Confirm delivery to the user afterwards.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        payment_id: {
          type: "string",
          description:
            "Optional payment id to send the receipt for. Omit to send the most recent payment's receipt.",
        },
        tenant_phone: {
          type: "string",
          description:
            "Optional. Tenant phone, for staff sending a receipt to a specific tenant. Tenants should omit this.",
        },
      },
      additionalProperties: false,
    },
  },
  lookup_landlord_report: {
    name: "lookup_landlord_report",
    description:
      "Look up a landlord's plot statement: occupancy (occupied vs vacant units), rent billed vs collected this month, tenants with arrears, expenses, agency management commission, net payout due, and the landlord portal link. Use when a landlord asks how their plots are doing, about payouts, or for a statement.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        landlord_name: {
          type: "string",
          description:
            "Optional. Landlord name, for agency staff querying a specific landlord. Landlords must omit this - their own portfolio is used.",
        },
      },
      additionalProperties: false,
    },
  },
  send_landlord_report_whatsapp: {
    name: "send_landlord_report_whatsapp",
    description:
      "Send this month's landlord statement/report to the landlord's registered WhatsApp number. Use when the landlord or an admin asks for the statement to be sent.",
    parametersJsonSchema: {
      type: "object",
      properties: {
        landlord_name: {
          type: "string",
          description:
            "Optional. Landlord to send to, for agency staff. Landlords should omit this.",
        },
      },
      additionalProperties: false,
    },
  },
  lookup_agent_portfolio_report: {
    name: "lookup_agent_portfolio_report",
    description:
      "Agency-wide portfolio report: plots and units managed, occupancy, rent billed vs collected, arrears, pending landlord payouts, commission earned, unreviewed M-Pesa transactions, open maintenance tickets, and a per-plot breakdown. Use when an agency owner or manager asks how the business or their plots are performing.",
    parametersJsonSchema: noArgs as unknown as Record<string, unknown>,
  },
  send_agent_report_whatsapp: {
    name: "send_agent_report_whatsapp",
    description:
      "Send the agency portfolio report to the signed-in owner/manager's own WhatsApp number. Use when they ask you to send the report.",
    parametersJsonSchema: noArgs as unknown as Record<string, unknown>,
  },
};

/**
 * Declarations the caller is actually allowed to use.
 * Unverified visitors receive an empty list — no financial tool is offered to
 * the model at all, so it cannot be talked into calling one.
 */
export function buildToolDeclarations(
  identity: AssistantIdentity
): FunctionDeclaration[] {
  return [...allowedTools(identity)].map((name) => DECLARATIONS[name]);
}

function scopeFor(identity: AssistantIdentity): WorkspaceScopeOptions {
  if (identity.role === "tenant") {
    return { role: "tenant", tenantId: identity.tenantId };
  }
  if (identity.role === "landlord") {
    return { role: "landlord", landlordName: identity.landlordName };
  }
  return { role: "admin" };
}

function str(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * Every `send_agent_report_whatsapp` failure is logged with this exact prefix
 * so a Render log search shows the reason (missing phone, workspace lookup,
 * Meta HTTP status/body, 24-hour-window rejection) instead of a silent swallow.
 * Only safe fields are logged — never the access token, and the destination is
 * reduced to its last four digits.
 */
function logAgentReportFailure(detail: Record<string, unknown>): void {
  console.error("[send_agent_report_whatsapp]", detail);
}

function last4(phone: string): string {
  return phone ? phone.slice(-4) : "";
}

/**
 * Provider text is shown to the model and logged. Strip anything that looks
 * like a Meta/Graph access token and cap the length, so a token can never leak
 * through an error body.
 */
export function safeProviderMessage(raw: string): string {
  return (raw || "")
    .replace(/EAA[A-Za-z0-9_-]{16,}/g, "[redacted]")
    .replace(/Bearer\s+\S+/gi, "Bearer [redacted]")
    .slice(0, 300);
}

/**
 * Runtime for one conversation turn. The scoped payload is loaded once and
 * reused, so several tool calls in a single turn stay consistent.
 */
export function createToolRuntime(
  identity: AssistantIdentity,
  period: string,
  branding: AssistantBranding
) {
  let cached: WorkspacePayload | null = null;

  async function payload(): Promise<WorkspacePayload> {
    if (!cached) {
      cached = await getWorkspacePayload(period, identity.agencyId, scopeFor(identity));
    }
    return cached;
  }

  /** Resolves which tenant a request is about, without ever leaving scope. */
  async function resolveTenantId(args: Record<string, unknown>): Promise<string> {
    if (identity.role === "tenant") return identity.tenantId;

    const phone = str(args.tenant_phone);
    if (!phone) return "";
    const ws = await payload();
    // `ws.tenants` is already scoped to this workspace (and, for a landlord,
    // to their own plots), so a phone belonging to someone else cannot match.
    return ws.tenants.find((t) => samePhone(t.phone, phone))?.id ?? "";
  }

  async function resolveLandlordName(args: Record<string, unknown>): Promise<string> {
    if (identity.role === "landlord") return identity.landlordName;
    const requested = str(args.landlord_name);
    if (!requested) return "";
    const ws = await payload();
    const match = ws.plots.find(
      (p) => p.landlordName.trim().toLowerCase() === requested.toLowerCase()
    );
    return match?.landlordName ?? "";
  }

  async function execute(
    name: string,
    rawArgs: unknown
  ): Promise<ToolExecution> {
    const args =
      rawArgs && typeof rawArgs === "object"
        ? (rawArgs as Record<string, unknown>)
        : {};

    if (!allowedTools(identity).has(name as ToolName)) {
      // Denied calls are reported as data, not thrown: the model must be able
      // to tell the user gracefully, and the denial is logged by the caller.
      return {
        data: {
          error: "not_permitted",
          message:
            "I am not able to share that from this account. Please contact the desk for help.",
        },
        summary: `denied tool=${name} role=${identity.role} verified=${identity.verified}`,
      };
    }

    switch (name as ToolName) {
      case "lookup_tenant_invoice": {
        const tenantId = await resolveTenantId(args);
        if (!tenantId) {
          return {
            data: {
              error: "tenant_not_found",
              message:
                "I could not match an active tenancy to that number in this workspace.",
            },
            summary: "tenant invoice: no matching tenant",
          };
        }
        const report = await buildTenantInvoiceReport({
          payload: await payload(),
          tenantId,
        });
        return {
          data: {
            ...report,
            formatted: renderTenantReport(report),
            currency: "KES",
          },
          summary: `tenant invoice ${report.tenantName} balance=${report.totalPayable}`,
        };
      }

      case "send_tenant_receipt_whatsapp": {
        // Only a tenant's own record, or staff acting inside their workspace.
        if (identity.role === "landlord") {
          return {
            data: {
              error: "not_permitted",
              message: "Only the tenant or agency staff can send a rent receipt.",
            },
            summary: "denied tenant receipt: landlord role",
          };
        }
        const tenantId = await resolveTenantId(args);
        if (!tenantId) {
          return {
            data: { error: "tenant_not_found", message: "No tenancy matched." },
            summary: "send receipt: no matching tenant",
          };
        }
        const ws = await payload();
        const tenant = findTenantInPayload(ws, tenantId);
        if (!tenant) {
          return {
            data: { error: "tenant_not_found", message: "No tenancy matched." },
            summary: "send receipt: tenant missing from payload",
          };
        }
        const wanted = str(args.payment_id);
        const payment = wanted
          ? ws.payments.find((p) => p.id === wanted && p.tenantId === tenantId)
          : ws.payments
              .filter((p) => p.tenantId === tenantId)
              .sort((a, b) => b.paymentDate.localeCompare(a.paymentDate))[0];

        if (!payment) {
          return {
            data: {
              error: "no_payment",
              message:
                "There is no recorded payment to receipt yet for this tenancy. The invoice is available instead.",
            },
            summary: "send receipt: no payment found",
          };
        }

        const delivery = await dispatchWhatsAppReceipt({
          paymentId: payment.id,
          mode: "auto",
          actorRole: identity.role,
          actorName: identity.actorName,
        });

        // `manual_ready` means the receipt is prepared but NOT delivered (no
        // Cloud API configured), so it must never be reported as sent.
        const delivered = delivery.status === "sent";

        return {
          data: {
            delivered,
            status: delivery.status,
            error: delivery.error,
            amount: payment.amount,
            receiptPath: `/print/receipt/${payment.id}`,
            tenantName: tenant.fullName,
            operationId: payment.id,
          },
          delivery: {
            to: tenant.phone,
            status: delivery.status,
            error: delivery.error,
          },
          summary: `receipt dispatch payment=${payment.id} status=${delivery.status}`,
        };
      }

      case "lookup_landlord_report": {
        const landlordName = await resolveLandlordName(args);
        if (!landlordName) {
          return {
            data: {
              error: "landlord_not_found",
              message: "I could not find plots registered to that landlord here.",
            },
            summary: "landlord report: not found",
          };
        }
        const report = await buildLandlordReport({
          payload: await payload(),
          landlordName,
        });
        return {
          data: {
            ...report,
            formatted: renderLandlordReport(report),
            currency: "KES",
          },
          summary: `landlord report ${landlordName} net=${report.netPayout}`,
        };
      }

      case "send_landlord_report_whatsapp": {
        const landlordName = await resolveLandlordName(args);
        if (!landlordName) {
          return {
            data: { error: "landlord_not_found", message: "No landlord matched." },
            summary: "send landlord report: not found",
          };
        }
        const ws = await payload();
        const report = await buildLandlordReport({ payload: ws, landlordName });
        if (!report.found) {
          return {
            data: { error: "landlord_not_found", message: "No landlord matched." },
            summary: "send landlord report: not found",
          };
        }
        // Destination comes from the plot record, never from the model.
        const destination =
          ws.plots
            .filter(
              (p) =>
                p.landlordName.trim().toLowerCase() === landlordName.toLowerCase()
            )
            .map((p) => p.landlordPhone)
            .find((phone) => phone.trim().length > 0) ?? "";

        if (!destination) {
          return {
            data: {
              error: "no_phone",
              message:
                "That landlord has no phone number on file, so I cannot send the statement. The desk can update it.",
            },
            summary: "send landlord report: no phone on file",
          };
        }

        const send = await sendWhatsAppText({
          agencyId: identity.agencyId,
          to: destination,
          body: renderLandlordReport(report),
          relatedType: "remittance",
        });

        return {
          data: {
            delivered: send.status === "sent" || send.status === "queued",
            status: send.status,
            error: send.error,
            portalPath: report.portalPath,
          },
          delivery: { to: destination, status: send.status, error: send.error },
          summary: `landlord statement sent ${landlordName} status=${send.status}`,
        };
      }

      case "lookup_agent_portfolio_report": {
        const report = await buildAgentPortfolioReport(await payload());
        return {
          data: {
            ...report,
            formatted: renderAgentReport(report),
            dashboardPath: "/dashboard",
            currency: "KES",
          },
          summary: `agency report plots=${report.plotCount} collected=${report.rentCollected}`,
        };
      }

      case "send_agent_report_whatsapp": {
        /**
         * Every exit path returns a structured `reason` and logs with the
         * `[send_agent_report_whatsapp]` prefix, so the model can tell the admin
         * *why* the WhatsApp copy did not go out and still offer the report
         * inline (`inlineReport`).
         */
        const agencyId = identity.agencyId;
        let ws: WorkspacePayload;
        let report: Awaited<ReturnType<typeof buildAgentPortfolioReport>>;
        try {
          ws = await payload();
          report = await buildAgentPortfolioReport(ws);
        } catch (error) {
          const message = safeProviderMessage(
            error instanceof Error ? error.message : "workspace lookup failed"
          );
          logAgentReportFailure({
            reason: "workspace_lookup_failed",
            agencyId,
            message,
          });
          return {
            data: {
              delivered: false,
              reason: "workspace_lookup_failed",
              error: "The report could not be loaded from the workspace.",
              errorMessage: message,
              dashboardPath: "/dashboard",
            },
            summary: "send agency report: workspace lookup failed",
          };
        }

        const formatted = renderAgentReport(report);
        const staffPhone = identity.staffUserId
          ? (ws.staffUsers.find(
              (u) => u.id === identity.staffUserId && u.agencyId === agencyId
            )?.phone ?? "")
          : "";
        const destination = resolveAgentReportDestination({
          identityPhone: identity.phone,
          staffPhone,
          workspacePhone: branding.primaryPhone,
          agencyId,
          brandingAgencyId: branding.agencyId,
          brandingIsPlatform: branding.isPlatform,
        });

        if (!destination.phone) {
          const reason =
            destination.reason === "no_phone"
              ? "no_phone"
              : "recipient_scope_mismatch";
          const message =
            reason === "no_phone"
              ? "There is no WhatsApp number on file for this account or workspace, so the report cannot be sent there. Add a phone number in Settings, or read the report inline."
              : "The report recipient could not be verified for this workspace, so nothing was sent. Read the report inline.";
          logAgentReportFailure({
            reason,
            agencyId,
            staffUserIdPresent: Boolean(identity.staffUserId),
            identityPhonePresent: Boolean(identity.phone),
            brandingAgencyMatch: branding.agencyId === agencyId,
            brandingIsPlatform: branding.isPlatform,
          });
          return {
            data: {
              delivered: false,
              status: "failed",
              reason,
              error: message,
              errorCode: 0,
              errorMessage: "",
              totalCollected: formatKES(report.rentCollected),
              dashboardPath: "/dashboard",
              inlineReport: formatted,
            },
            summary: `send agency report: ${reason}`,
          };
        }

        let send: SendWhatsAppTextResult;
        try {
          send = await sendWhatsAppText({
            agencyId,
            to: destination.phone,
            body: formatted,
            relatedType: "remittance",
          });
        } catch (error) {
          const message = safeProviderMessage(
            error instanceof Error ? error.message : "send threw"
          );
          logAgentReportFailure({
            reason: "send_failed",
            agencyId,
            toLast4: last4(destination.phone),
            message,
          });
          return {
            data: {
              delivered: false,
              status: "failed",
              reason: "send_failed",
              error: "WhatsApp did not accept the report.",
              errorCode: 0,
              errorMessage: message,
              totalCollected: formatKES(report.rentCollected),
              dashboardPath: "/dashboard",
              inlineReport: formatted,
            },
            summary: "send agency report: send threw",
          };
        }

        const verdict = classifyAgentReportDelivery(send);
        const errorMessage = verdict.delivered
          ? ""
          : safeProviderMessage(send.error);
        if (!verdict.delivered) {
          logAgentReportFailure({
            reason: verdict.reason,
            agencyId,
            toLast4: last4(destination.phone),
            recipientSource: destination.source,
            sendStatus: send.status,
            provider: send.provider,
            httpStatus: send.httpStatus ?? 0,
            errorCode: send.errorCode,
            fbtraceId: send.fbtraceId ?? "",
            errorMessage,
          });
        }

        return {
          data: {
            delivered: verdict.delivered,
            status: send.status,
            reason: verdict.reason,
            error: verdict.delivered ? "" : verdict.message,
            errorCode: send.errorCode,
            errorMessage,
            totalCollected: formatKES(report.rentCollected),
            dashboardPath: "/dashboard",
            ...(verdict.delivered ? {} : { inlineReport: formatted }),
          },
          delivery: {
            to: destination.phone,
            status: send.status,
            error: errorMessage,
          },
          summary: `agency report ${verdict.delivered ? "sent" : "not sent"} reason=${verdict.reason}`,
        };
      }

      default:
        return {
          data: { error: "unknown_tool", message: "That action is not available." },
          summary: `unknown tool=${name}`,
        };
    }
  }

  return { execute, declarations: buildToolDeclarations(identity) };
}
