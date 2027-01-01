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
  tenantScopeMatches,
  type AssistantIdentity,
} from "./identity";
import type { AssistantBranding } from "./branding";
import {
  classifyAgentReportDelivery,
  resolveAgentReportDestination,
} from "./agent-report";
import { isAgencySandboxOnly } from "@/lib/whatsapp-channels";
import { SANDBOX_SEND_BLOCKED } from "@/lib/whatsapp-send";
import {
  buildAgentPortfolioReport,
  buildLandlordReport,
  buildTenantInvoiceReport,
  findTenantInPayload,
  renderAgentReport,
  renderLandlordReport,
  renderTenantReport,
} from "./reports";
import {
  PUBLIC_TOOL_DECLARATIONS,
  executePublicTool,
} from "./public-tools";
import type { PublicListingContext } from "./public-context";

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
  "get_my_invoice",
  "get_my_balance",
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
      // Self-service reads are the ONLY financial tools a tenant gets, and they
      // are hard-wired to `(agencyId, tenantId)` — there is no argument that can
      // widen them to another unit or another workspace.
      allowed.add("get_my_invoice");
      allowed.add("get_my_balance");
      allowed.add("lookup_tenant_invoice");
      allowed.add("send_tenant_receipt_whatsapp");
      break;
    case "scout":
      // Scouts are field staff: they may post and manage listings, never read a
      // ledger, invoice, balance, commission figure or payout.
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
  get_my_invoice: {
    name: "get_my_invoice",
    description:
      "Read the signed-in tenant's own live rent invoice: unit, monthly rent, current water bill, total invoiced this period, payments recorded and the outstanding balance. Use when a tenant asks for their invoice or statement. It only ever returns the caller's own tenancy.",
    parametersJsonSchema: noArgs as unknown as Record<string, unknown>,
  },
  get_my_balance: {
    name: "get_my_balance",
    description:
      "Read the signed-in tenant's own outstanding balance only (rent balance, water balance and total due). Use when a tenant asks what they owe, their arrears, or their balance. Read-only and limited to the caller's own tenancy.",
    parametersJsonSchema: noArgs as unknown as Record<string, unknown>,
  },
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

export interface ToolRuntimeOptions {
  /**
   * `public_feed` is the `/houses` house-hunter surface: ONLY the public
   * listing tools are declared and executed, even when the browser happens to
   * carry a portal/OTP/dashboard credential. Financial tools stay on verified
   * portal sessions.
   */
  surface?: "portal" | "public_feed";
  /** Optional sanitized snapshot of the card currently on screen. */
  listingContext?: PublicListingContext | null;
}

/**
 * Runtime for one conversation turn. The scoped payload is loaded once and
 * reused, so several tool calls in a single turn stay consistent.
 */
export function createToolRuntime(
  identity: AssistantIdentity,
  period: string,
  branding: AssistantBranding,
  options: ToolRuntimeOptions = {}
) {
  const publicFeed = options.surface === "public_feed";
  let cached: WorkspacePayload | null = null;
  /**
   * Cached sandbox answer for this turn. A sandbox-only channel may read
   * listings and answer questions, but nothing financial is ever delivered
   * through it (migration 0037, `agency_whatsapp_channels.is_sandbox_only`).
   */
  let sandboxOnlyFlag: boolean | null = null;

  async function sandboxOnly(): Promise<boolean> {
    if (sandboxOnlyFlag === null) {
      sandboxOnlyFlag = await isAgencySandboxOnly(identity.agencyId).catch(
        () => false
      );
    }
    return sandboxOnlyFlag;
  }

  /** Structured refusal the model can explain plainly, never a silent drop. */
  function sandboxRefusal(kind: string, inline?: Record<string, unknown>): ToolExecution {
    return {
      data: {
        delivered: false,
        status: "blocked",
        reason: "sandbox_only",
        error:
          "This workspace's WhatsApp channel is sandbox-only, so live invoices, balances, receipts and reports are not sent to customers.",
        ...(inline ?? {}),
      },
      summary: `sandbox blocked ${kind}`,
    };
  }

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

  /**
   * Second scoping boundary: the payload must belong to the caller's agency and
   * the tenant id must be the caller's own. Every tenant read goes through it.
   */
  async function scopedTenantPayload(tenantId: string): Promise<WorkspacePayload | null> {
    const ws = await payload();
    const ok = tenantScopeMatches({
      identityAgencyId: identity.agencyId,
      payloadAgencyId: ws.agency.id,
      identityTenantId: identity.tenantId,
      tenantId,
    });
    return ok ? ws : null;
  }

  async function execute(
    name: string,
    rawArgs: unknown
  ): Promise<ToolExecution> {
    const args =
      rawArgs && typeof rawArgs === "object"
        ? (rawArgs as Record<string, unknown>)
        : {};

    // Public listings feed: only the four house-hunter tools can ever run.
    // This gate runs even if the model hallucinates a financial tool name.
    if (publicFeed) {
      return await executePublicTool(name, args, {
        branding,
        listingContext: options.listingContext ?? null,
      });
    }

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
      /**
       * SELF-SERVICE READS (read-only, `(agencyId, tenantId)`-scoped).
       *
       * Both tools exist so a tenant can ask "send me my invoice" or "what do I
       * owe?" without the model being handed a phone argument it could point at
       * somebody else. The tenant id comes from the verified identity and the
       * workspace payload is loaded with `{ role: "tenant", tenantId }`, so a
       * second scoping boundary backs up the first.
       */
      case "get_my_invoice": {
        if (identity.role !== "tenant" || !identity.tenantId) {
          return {
            data: {
              error: "not_permitted",
              message:
                "This is only available to the signed-in tenant's own account. If you are agency staff, use the invoice lookup instead.",
            },
            summary: `denied get_my_invoice role=${identity.role}`,
          };
        }
        const scoped = await scopedTenantPayload(identity.tenantId);
        if (!scoped) {
          return {
            data: {
              error: "scope_mismatch",
              message:
                "I could not confirm that this account belongs to your workspace, so I have not shown any figures. Please contact the office.",
            },
            summary: "get_my_invoice: scope guard refused",
          };
        }
        const report = await buildTenantInvoiceReport({
          payload: scoped,
          tenantId: identity.tenantId,
        });
        if (!report.found) {
          return {
            data: {
              error: "tenant_not_found",
              message:
                "I could not find an active tenancy on this account. Please contact the office so the team can check.",
            },
            summary: "get_my_invoice: no active tenancy",
          };
        }
        return {
          data: {
            ...report,
            formatted: renderTenantReport(report),
            currency: "KES",
            readOnly: true,
          },
          summary: `get_my_invoice tenant=${identity.tenantId} total=${report.totalPayable}`,
        };
      }

      case "get_my_balance": {
        if (identity.role !== "tenant" || !identity.tenantId) {
          return {
            data: {
              error: "not_permitted",
              message:
                "This is only available to the signed-in tenant's own account.",
            },
            summary: `denied get_my_balance role=${identity.role}`,
          };
        }
        const scoped = await scopedTenantPayload(identity.tenantId);
        if (!scoped) {
          return {
            data: {
              error: "scope_mismatch",
              message:
                "I could not confirm that this account belongs to your workspace, so I have not shown any figures. Please contact the office.",
            },
            summary: "get_my_balance: scope guard refused",
          };
        }
        const report = await buildTenantInvoiceReport({
          payload: scoped,
          tenantId: identity.tenantId,
        });
        if (!report.found) {
          return {
            data: {
              error: "tenant_not_found",
              message:
                "I could not find an active tenancy on this account. Please contact the office so the team can check.",
            },
            summary: "get_my_balance: no active tenancy",
          };
        }
        const totalDue = Math.max(0, report.totalPayable);
        return {
          data: {
            found: true,
            tenantName: report.tenantName,
            plotName: report.plotName,
            unitNumber: report.unitNumber,
            period: report.period,
            periodLabel: report.periodLabel,
            rentBalance: Math.max(0, report.rentBalance),
            waterBalance: Math.max(0, report.waterBalance),
            totalPayable: totalDue,
            currency: "KES",
            readOnly: true,
            formatted:
              totalDue > 0
                ? `Your balance is ${formatKES(totalDue)} (${report.periodLabel}). Rent outstanding: ${formatKES(Math.max(0, report.rentBalance))}` +
                  (report.waterBalance > 0
                    ? `, water outstanding: ${formatKES(Math.max(0, report.waterBalance))}.`
                    : ".")
                : `Your account is fully settled for ${report.periodLabel}. Thank you.`,
          },
          summary: `get_my_balance tenant=${identity.tenantId} due=${totalDue}`,
        };
      }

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

        if (await sandboxOnly()) {
          return sandboxRefusal("receipt", {
            tenantName: tenant.fullName,
            amount: payment.amount,
            receiptPath: `/print/receipt/${payment.id}`,
            inlineReport: "The receipt is ready in the portal; open it from the link above.",
          });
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

        const sandboxBlocked = (delivery.error || "")
          .toLowerCase()
          .includes(SANDBOX_SEND_BLOCKED);

        return {
          data: {
            delivered,
            status: delivery.status,
            reason: sandboxBlocked ? "sandbox_only" : "",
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

        const formattedLandlordReport = renderLandlordReport(report);
        if (await sandboxOnly()) {
          return sandboxRefusal("landlord statement", {
            portalPath: report.portalPath,
            inlineReport: formattedLandlordReport,
          });
        }

        const send = await sendWhatsAppText({
          agencyId: identity.agencyId,
          to: destination,
          body: formattedLandlordReport,
          relatedType: "remittance",
          kind: "report",
        });

        const landlordSandboxBlocked = (send.error || "")
          .toLowerCase()
          .includes(SANDBOX_SEND_BLOCKED);

        return {
          data: {
            delivered: send.status === "sent" || send.status === "queued",
            status: send.status,
            reason: landlordSandboxBlocked ? "sandbox_only" : "",
            error: send.error,
            portalPath: report.portalPath,
            ...(landlordSandboxBlocked
              ? { inlineReport: formattedLandlordReport }
              : {}),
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

        if (await sandboxOnly()) {
          logAgentReportFailure({ reason: "sandbox_only", agencyId });
          return sandboxRefusal("agency report", {
            totalCollected: formatKES(report.rentCollected),
            dashboardPath: "/dashboard",
            inlineReport: formatted,
          });
        }

        let send: SendWhatsAppTextResult;
        try {
          send = await sendWhatsAppText({
            agencyId,
            to: destination.phone,
            body: formatted,
            relatedType: "remittance",
            kind: "report",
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

  return {
    execute,
    declarations: publicFeed
      ? [...PUBLIC_TOOL_DECLARATIONS]
      : buildToolDeclarations(identity),
  };
}
